/**
 * Claude Code local session helpers.
 *
 * Pure functions and constants for working with `claude` CLI sessions:
 * project directory encoding, transcript path resolution, spawning
 * `claude -p` for prompt delivery and session creation.
 */

import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { debugLog, debugError } from '../../core/logger.mjs';
import { buildRuntimeEnv } from '../../core/runtime-env.mjs';

export const CC_PROJECTS_DIR = process.env.CC_PROJECTS_DIR || `${homedir()}/.claude/projects`;
// Only watch sessions active in last 24h.
export const CC_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_CC_EXEC_TIMEOUT_MS = 7200 * 1000;

export function prettyProjectName(encoded) {
  // "-home-wei-Projects-myapp" → "myapp"
  const parts = encoded.replace(/^-/, '').split('-');
  // Find the last meaningful segment (skip home, user, Projects)
  const skip = new Set(['home', 'wei', 'Projects']);
  const meaningful = parts.filter(p => !skip.has(p));
  return meaningful.join('-') || encoded;
}

export function encodeClaudeProjectDir(projectDir) {
  return `-${String(projectDir || '').replace(/^\/+/, '').replace(/\//g, '-')}`;
}

export function getClaudeTranscriptPath(projectDir, sessionId) {
  return join(CC_PROJECTS_DIR, encodeClaudeProjectDir(projectDir), `${sessionId}.jsonl`);
}

// Try to recover a human-readable error string from `claude -p
// --output-format json` stdout when the child exits non-zero. The
// stream prints jsonl events; on failure the last `result` event
// (or any event with `is_error: true`) usually carries the message.
function extractCCError(stdout) {
  if (!stdout) return null;
  const lines = stdout.split('\n').map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    let parsed;
    try { parsed = JSON.parse(lines[i]); } catch { continue; }
    if (parsed?.is_error && typeof parsed.result === 'string') return parsed.result;
    if (typeof parsed?.error === 'string') return parsed.error;
    if (typeof parsed?.error?.message === 'string') return parsed.error.message;
    if (parsed?.type === 'result' && typeof parsed.result === 'string') return parsed.result;
  }
  // Fallback: raw last line
  return lines[lines.length - 1] || null;
}

function extractCCResultPayload(stdout) {
  if (!stdout) return null;
  const lines = stdout.split('\n').map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed?.type === 'result') return parsed;
      if (typeof parsed?.result === 'string') return parsed;
    } catch {}
  }
  return null;
}

function extractCCAssistantText(payload) {
  const content = payload?.message?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

export function runCCPrompt({ sessionId, projectDir, message, timeoutMs = Number(process.env.CC_EXEC_TIMEOUT_MS || DEFAULT_CC_EXEC_TIMEOUT_MS) }) {
  const args = sessionId
    ? ['-p', message, '--resume', sessionId, '--dangerously-skip-permissions', '--output-format', 'json']
    : ['-p', message, '--dangerously-skip-permissions', '--output-format', 'json'];

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = spawn('claude', args, { cwd: projectDir, env: buildRuntimeEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    let settled = false;

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      fn(value);
    };

    child.stdout.on('data', (chunk) => { stdout += chunk; });

    let timeout = null;
    if (timeoutMs > 0) {
      timeout = setTimeout(() => { child.kill('SIGTERM'); }, timeoutMs);
      timeout.unref();
    }

    child.on('error', (err) => {
      const wrapped = new Error(err.message || 'claude spawn failed');
      wrapped.info = {
        ok: false,
        code: null,
        signal: null,
        durationMs: Date.now() - startedAt,
        kind: 'spawn-failed',
        error: err.message,
      };
      settle(reject, wrapped);
    });

    child.on('exit', (code, signal) => {
      const durationMs = Date.now() - startedAt;
      if (signal) {
        const wrapped = new Error(extractCCError(stdout) || `claude killed by ${signal}`);
        wrapped.info = {
          ok: false,
          code: null,
          signal,
          durationMs,
          kind: 'killed',
          errorMessage: extractCCError(stdout),
        };
        settle(reject, wrapped);
        return;
      }
      if (code !== 0) {
        const wrapped = new Error(extractCCError(stdout) || `claude exited with code ${code}`);
        wrapped.info = {
          ok: false,
          code,
          signal: null,
          durationMs,
          kind: 'exit-error',
          errorMessage: extractCCError(stdout),
        };
        settle(reject, wrapped);
        return;
      }

      const payload = extractCCResultPayload(stdout);
      if (!payload || typeof payload.result !== 'string') {
        const wrapped = new Error('claude result missing from stdout');
        wrapped.info = {
          ok: false,
          code: 0,
          signal: null,
          durationMs,
          kind: 'invalid-output',
          errorMessage: wrapped.message,
        };
        settle(reject, wrapped);
        return;
      }

      settle(resolve, {
        sessionId: typeof payload.session_id === 'string' ? payload.session_id : sessionId || null,
        text: payload.result,
        durationMs,
        stopReason: payload.stop_reason || null,
        raw: payload,
      });
    });
  });
}

export function streamCCPrompt({
  sessionId,
  projectDir,
  message,
  timeoutMs = Number(process.env.CC_EXEC_TIMEOUT_MS || DEFAULT_CC_EXEC_TIMEOUT_MS),
  onEvent,
}) {
  const args = sessionId
    ? ['-p', message, '--resume', sessionId, '--verbose', '--output-format', 'stream-json', '--include-partial-messages', '--dangerously-skip-permissions']
    : ['-p', message, '--verbose', '--output-format', 'stream-json', '--include-partial-messages', '--dangerously-skip-permissions'];

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = spawn('claude', args, { cwd: projectDir, env: buildRuntimeEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    let buffer = '';
    let settled = false;
    let seenTurnStart = false;
    let activeSessionId = sessionId || null;
    let finalText = '';
    let eventChain = Promise.resolve();

    const emit = (event) => {
      if (typeof onEvent !== 'function') return;
      eventChain = eventChain
        .then(() => onEvent(event))
        .catch(() => {});
      return eventChain;
    };

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      eventChain
        .catch(() => {})
        .finally(() => fn(value));
    };

    const parseLine = (line) => {
      let parsed;
      try { parsed = JSON.parse(line); } catch { return; }

      if (typeof parsed?.session_id === 'string') {
        activeSessionId = parsed.session_id;
      }

      if (!seenTurnStart && activeSessionId && (parsed?.type === 'system' || parsed?.type === 'stream_event')) {
        seenTurnStart = true;
        emit({ type: 'turn.started', sessionId: activeSessionId });
      }

      if (parsed?.type === 'stream_event' && parsed.event?.type === 'content_block_delta') {
        const deltaText = parsed.event?.delta?.text;
        if (typeof deltaText === 'string' && deltaText) {
          finalText += deltaText;
          emit({ type: 'message.delta', sessionId: activeSessionId, text: deltaText });
        }
        return;
      }

      if (parsed?.type === 'assistant') {
        const assistantText = extractCCAssistantText(parsed);
        if (assistantText) finalText = assistantText;
        return;
      }

      if (parsed?.type === 'result' && typeof parsed.result === 'string') {
        finalText = parsed.result;
      }
    };

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      buffer += text;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        parseLine(trimmed);
      }
    });

    let timeout = null;
    if (timeoutMs > 0) {
      timeout = setTimeout(() => { child.kill('SIGTERM'); }, timeoutMs);
      timeout.unref();
    }

    child.on('error', (err) => {
      const wrapped = new Error(err.message || 'claude spawn failed');
      wrapped.info = {
        ok: false,
        code: null,
        signal: null,
        durationMs: Date.now() - startedAt,
        kind: 'spawn-failed',
        error: err.message,
      };
      settle(reject, wrapped);
    });

    child.on('exit', (code, signal) => {
      const durationMs = Date.now() - startedAt;
      const trailing = buffer.trim();
      if (trailing) parseLine(trailing);
      if (signal) {
        const wrapped = new Error(extractCCError(stdout) || `claude killed by ${signal}`);
        wrapped.info = {
          ok: false,
          code: null,
          signal,
          durationMs,
          kind: 'killed',
          errorMessage: extractCCError(stdout),
        };
        settle(reject, wrapped);
        return;
      }
      if (code !== 0) {
        const wrapped = new Error(extractCCError(stdout) || `claude exited with code ${code}`);
        wrapped.info = {
          ok: false,
          code,
          signal: null,
          durationMs,
          kind: 'exit-error',
          errorMessage: extractCCError(stdout),
        };
        settle(reject, wrapped);
        return;
      }
      const payload = extractCCResultPayload(stdout);
      if (payload?.result && typeof payload.result === 'string') {
        finalText = payload.result;
      }
      if (!finalText) {
        const wrapped = new Error('claude result missing from stdout');
        wrapped.info = {
          ok: false,
          code: 0,
          signal: null,
          durationMs,
          kind: 'invalid-output',
          errorMessage: wrapped.message,
        };
        settle(reject, wrapped);
        return;
      }
      settle(resolve, {
        sessionId: activeSessionId || (typeof payload?.session_id === 'string' ? payload.session_id : sessionId || null),
        text: finalText,
        durationMs,
        stopReason: payload?.stop_reason || null,
        raw: payload || null,
      });
    });
  });
}

export async function createCCSession({ projectDir, message, timeoutMs = Number(process.env.CC_EXEC_TIMEOUT_MS || DEFAULT_CC_EXEC_TIMEOUT_MS) }) {
  const result = await runCCPrompt({ projectDir, message, timeoutMs });
  if (!result?.sessionId) {
    const wrapped = new Error('claude session_id missing from output');
    wrapped.info = {
      ok: false,
      code: 0,
      signal: null,
      durationMs: result?.durationMs || 0,
      kind: 'invalid-output',
      errorMessage: wrapped.message,
    };
    throw wrapped;
  }
  return {
    sessionId: String(result.sessionId),
    resultText: typeof result.text === 'string' ? result.text : '',
    durationMs: result.durationMs || 0,
    raw: result.raw || null,
  };
}
