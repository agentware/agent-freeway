/**
 * cc-watcher.mjs
 *
 * Watches Claude Code sessions for new output and exposes transcript helpers.
 * agent-freeway uses this to discover sessions, sync transcript history,
 * and detect new transcript entries.
 */

import { readFileSync, statSync, watch } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';

// ── Discover Sessions ───────────────────────────────────────────────────

/**
 * Scan a .claude/projects/ directory for session .jsonl files.
 * Returns an array of { sessionId, project, path, projectDir }.
 */
export async function discoverSessions(claudeProjectsDir) {
  const sessions = [];

  let projectDirs;
  try {
    projectDirs = await readdir(claudeProjectsDir);
  } catch {
    return sessions;
  }

  for (const projName of projectDirs) {
    const projPath = join(claudeProjectsDir, projName);

    let files;
    try {
      files = await readdir(projPath);
    } catch {
      continue;
    }

    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      if (file.includes('subagent')) continue;

      const filePath = join(projPath, file);
      try {
        statSync(filePath);
      } catch {
        continue;
      }

      const sessionId = basename(file, '.jsonl');

      // Read cwd directly from transcript (first user entry has it)
      let projectDir = null;
      try {
        const content = readFileSync(filePath, 'utf8');
        for (const line of content.split('\n')) {
          if (!line.trim()) continue;
          const entry = JSON.parse(line);
          if (entry.cwd) {
            projectDir = entry.cwd;
            break;
          }
        }
      } catch { /* ignore */ }

      if (!projectDir) {
        // Fallback: naive decode
        projectDir = '/' + projName.replace(/^-/, '').replace(/-/g, '/');
      }

      sessions.push({
        sessionId,
        project: projName,
        path: filePath,
        projectDir,
      });
    }
  }

  return sessions;
}

// ── Watch Transcript ────────────────────────────────────────────────────

/**
 * Watch a transcript .jsonl file for new assistant messages.
 * Calls onMessage(msg) when a new assistant message is detected.
 * msg = { type: 'assistant', text: string, raw: object }
 *
 * Returns a cleanup function to stop watching.
 */
export function watchTranscript(transcriptPath, onMessage) {
  let lastSize = 0;

  try {
    lastSize = statSync(transcriptPath).size;
  } catch {
    // File might not exist yet
  }

  const checkForNew = () => {
    let currentSize;
    try {
      currentSize = statSync(transcriptPath).size;
    } catch {
      return;
    }

    if (currentSize <= lastSize) return;

    // Read only the new bytes (use Buffer to slice by byte offset, not char offset)
    const buf = readFileSync(transcriptPath);
    const newContent = buf.subarray(lastSize).toString('utf8');
    lastSize = currentSize;

    // Parse new lines
    const lines = newContent.split('\n').filter(l => l.trim());
    for (const line of lines) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }

      if (entry.type !== 'assistant' && entry.type !== 'user') continue;

      // Extract text and tool info from the message content
      const content = entry.message?.content;
      let text = '';
      let toolNames = [];
      if (typeof content === 'string') {
        text = content;
      } else if (Array.isArray(content)) {
        text = content
          .filter(c => c.type === 'text')
          .map(c => c.text)
          .join('\n');
        toolNames = content
          .filter(c => c.type === 'tool_use')
          .map(c => c.name);
      }

      const stopReason = entry.message?.stop_reason;

      // Emit tool_use events (agent is processing)
      if (entry.type === 'assistant' && toolNames.length > 0 && stopReason === 'tool_use') {
        Promise.resolve(onMessage({ type: 'tool_use', text: '', toolNames, raw: entry })).catch((err) => {
          console.error('[cc-watcher] onMessage failed:', err.message);
        });
        continue; // Don't also emit as text message
      }

      if (!text) continue;

      Promise.resolve(onMessage({ type: entry.type, text, raw: entry })).catch((err) => {
        console.error('[cc-watcher] onMessage failed:', err.message);
      });
    }
  };

  // Use fs.watch for instant detection, poll as fallback
  let watcher;
  try {
    watcher = watch(transcriptPath, { persistent: false }, () => {
      checkForNew();
    });
  } catch {
    // fs.watch not available, fall back to polling
  }

  const interval = setInterval(checkForNew, 2000);

  return () => {
    clearInterval(interval);
    watcher?.close();
  };
}

// ── Parse Transcript ────────────────────────────────────────────────────

/**
 * Extract text from a transcript entry's message content.
 */
function extractText(entry) {
  const content = entry.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter(c => c.type === 'text').map(c => c.text).join('\n');
  }
  return '';
}

/**
 * Read transcript and return all user/assistant messages.
 * Each entry: { type: 'user'|'assistant', text: string, timestamp: number }
 */
export function readTranscript(transcriptPath) {
  let content;
  try {
    content = readFileSync(transcriptPath, 'utf8');
  } catch {
    return [];
  }

  const messages = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }

    if (entry.type !== 'user' && entry.type !== 'assistant') continue;

    const text = extractText(entry);
    if (!text) continue;

    // Use message timestamp if available, otherwise approximate
    const timestamp = entry.message?.timestamp || entry.timestamp || 0;
    messages.push({ type: entry.type, text, timestamp });
  }

  return messages;
}
