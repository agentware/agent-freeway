/**
 * Claude Code runtime entry point.
 *
 * Exposes a narrow surface an adapter can use to drive a Claude Code
 * session without knowing anything about the `claude` binary's calling
 * convention. The adapter decides rotation and message routing; the
 * runtime owns the binary-level details.
 */

import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import {
  createCCSession,
  runCCPrompt,
  streamCCPrompt,
  prettyProjectName,
  getClaudeTranscriptPath,
  CC_PROJECTS_DIR,
  CC_MAX_AGE_MS,
} from './session.mjs';
import { discoverSessions } from '../../../cc-watcher.mjs';
import { buildImageMessageFromInbound } from '../../core/media/inbound.mjs';
import { normalizeOutboundMedia } from '../../core/media/outbound.mjs';
import { emitWorkerEvent } from '../../core/events/worker-events.mjs';
import {
  shouldStreamRuntime,
  sendAdapterMessage,
  sendResult,
  reportSubprocessFailure,
  terminalRuntimeFailure,
  updateBindingRuntimeMeta,
} from '../../core/runtime-support.mjs';

export const claudeCodeRuntime = {
  name: 'claude_code',

  // Start a new Claude session without blocking on local transcript
  // discovery. The live turn path trusts stdout/session_id; transcript
  // indexing is a separate concern.
  async createSession({ projectDir, text }) {
    return createCCSession({ projectDir, message: text });
  },

  // Run a Claude turn and wait for the final result on stdout. This is
  // the worker-first path used by the adapter for direct reply delivery.
  runTurn({ sessionId, projectDir }, text, opts = {}) {
    return runCCPrompt({ sessionId, projectDir, message: text, timeoutMs: opts.timeoutMs });
  },

  runTurnStream({ sessionId, projectDir }, text, opts = {}) {
    return streamCCPrompt({
      sessionId,
      projectDir,
      message: text,
      timeoutMs: opts.timeoutMs,
      onEvent: opts.onEvent,
    });
  },

  // Enumerate local CC sessions from disk. Used by adapter setup / bind
  // flows to verify a sessionId exists locally before creating or
  // updating a binding. Each session carries enough metadata for the
  // adapter to round-trip it back into backend-specific channel meta.
  async listLocalSessions() {
    return discoverSessions(CC_PROJECTS_DIR);
  },

  async resolveBinding(payload) {
    const requestedProjectDir = String(payload?.projectDir || payload?.workdir || payload?.cwd || '').trim();

    if (payload?.sessionId) {
      const sessions = await this.listLocalSessions();
      const session = sessions.find((entry) => entry.sessionId === payload.sessionId);
      if (!session) {
        throw new Error('session not found locally');
      }
      return {
        runtime: this.name,
        displayName: payload?.name || this.formatDisplayName(session) || basename(session.projectDir || '') || 'Claude Code',
        runtimeMeta: {
          sessionId: session.sessionId,
          project: session.project,
          workdir: session.projectDir,
          projectDir: session.projectDir,
          path: session.path,
          rotatePending: false,
        },
      };
    }

    if (!requestedProjectDir) {
      throw new Error('projectDir or sessionId is required for claude_code binding');
    }
    if (!existsSync(requestedProjectDir)) {
      throw new Error(`project dir not found locally: ${requestedProjectDir}`);
    }

    return {
      runtime: this.name,
      displayName: payload?.name || basename(requestedProjectDir) || 'Claude Code',
      runtimeMeta: {
        sessionId: null,
        project: basename(requestedProjectDir) || '',
        workdir: requestedProjectDir,
        projectDir: requestedProjectDir,
        path: null,
        rotatePending: false,
      },
    };
  },

  async deliverTurn(inbound, ctx) {
    const binding = ctx.getBinding(inbound.bindingId);
    if (!binding) return false;
    const adapter = ctx.adapter;
    const meta = binding.runtimeMeta || {};
    const projectDir = meta.projectDir;
    const sessionId = meta.sessionId || binding.id;

    if (!projectDir || !existsSync(projectDir)) {
      await sendAdapterMessage(adapter, binding, {
        type: 'assistant',
        text: `⚠️ Claude Code project dir not found: ${projectDir || '(missing)'}`,
        media: [],
        replyToMessageId: inbound.messageId || null,
      });
      return true;
    }

    const message = inbound.action === 'image'
      ? await buildImageMessageFromInbound(inbound, 'claude-code')
      : inbound.text;

    const shouldRotate = !meta.sessionId || meta.rotatePending;
    if (shouldRotate) {
      await emitWorkerEvent({
        adapter,
        binding,
        agent: this.name,
        sessionId: sessionId || binding.id,
        cwd: projectDir,
        replyToMessageId: inbound.messageId || null,
        event: {
          hook_event_name: 'worker.turn.start',
          worker_event_name: 'worker.turn.start',
        },
        logger: ctx.logger,
      });
      try {
        const created = await this.createSession({ projectDir, text: message });
        const nextBinding = await updateBindingRuntimeMeta(ctx, binding, {
          sessionId: created.sessionId,
          projectDir,
          path: null,
          rotatePending: false,
          lastRotatedAt: new Date().toISOString(),
        }, { status: 'connected' });
        if (created.resultText && created.resultText.trim()) {
          await sendAdapterMessage(adapter, nextBinding, {
            type: 'assistant',
            text: created.resultText,
            media: [],
            replyToMessageId: inbound.messageId || null,
          });
        }
        await emitWorkerEvent({
          adapter,
          binding: nextBinding,
          agent: this.name,
          sessionId: created.sessionId,
          cwd: projectDir,
          replyToMessageId: inbound.messageId || null,
          event: {
            hook_event_name: 'Stop',
            worker_event_name: 'worker.turn.complete',
          },
          logger: ctx.logger,
        });
        return true;
      } catch (err) {
        await emitWorkerEvent({
          adapter,
          binding,
          agent: this.name,
          sessionId: sessionId || binding.id,
          cwd: projectDir,
          replyToMessageId: inbound.messageId || null,
          event: {
            hook_event_name: 'worker.turn.error',
            worker_event_name: 'worker.turn.error',
            error: err?.message || 'Claude Code failed',
          },
          logger: ctx.logger,
        });
        await reportSubprocessFailure({
          adapter,
          binding,
          inbound,
          runtimeName: 'Claude Code',
          info: err?.info || {
            ok: false,
            kind: 'exit-error',
            errorMessage: err?.message || 'Claude Code failed',
            durationMs: 0,
          },
        });
        return terminalRuntimeFailure(err?.message || 'Claude Code failed');
      }
    }

    try {
      const result = shouldStreamRuntime(this.name, this)
        ? await this.runTurnStream({ sessionId, projectDir }, message, {
            onEvent: async (event) => {
              if (event?.type === 'turn.started') {
                await emitWorkerEvent({
                  adapter,
                  binding,
                  agent: this.name,
                  sessionId: event.sessionId || sessionId,
                  cwd: projectDir,
                  replyToMessageId: inbound.messageId || null,
                  event: {
                    hook_event_name: 'worker.turn.start',
                    worker_event_name: 'worker.turn.start',
                  },
                  logger: ctx.logger,
                });
              } else if (event?.type === 'message.delta' && event.text) {
                await emitWorkerEvent({
                  adapter,
                  binding,
                  agent: this.name,
                  sessionId: event.sessionId || sessionId,
                  cwd: projectDir,
                  replyToMessageId: inbound.messageId || null,
                  event: {
                    hook_event_name: 'worker.message.delta',
                    worker_event_name: 'worker.message.delta',
                    delta: event.text,
                  },
                  logger: ctx.logger,
                });
              }
            },
          })
        : await this.runTurn({ sessionId, projectDir }, message);
      if (result?.sessionId && result.sessionId !== sessionId) {
        await updateBindingRuntimeMeta(ctx, binding, { sessionId: result.sessionId }, { status: 'connected' });
      }
      await sendResult(adapter, binding, inbound, {
        ...result,
        media: normalizeOutboundMedia(result),
      });
      await emitWorkerEvent({
        adapter,
        binding,
        agent: this.name,
        sessionId: result?.sessionId || sessionId,
        cwd: projectDir,
        replyToMessageId: inbound.messageId || null,
        event: {
          hook_event_name: 'Stop',
          worker_event_name: 'worker.turn.complete',
        },
        logger: ctx.logger,
      });
      return true;
    } catch (err) {
      await emitWorkerEvent({
        adapter,
        binding,
        agent: this.name,
        sessionId,
        cwd: projectDir,
        replyToMessageId: inbound.messageId || null,
        event: {
          hook_event_name: 'worker.turn.error',
          worker_event_name: 'worker.turn.error',
          error: err?.message || 'Claude Code failed',
        },
        logger: ctx.logger,
      });
      await reportSubprocessFailure({
        adapter,
        binding,
        inbound,
        runtimeName: 'Claude Code',
        info: err?.info || {
          ok: false,
          kind: 'exit-error',
          errorMessage: err?.message || 'Claude Code failed',
          durationMs: 0,
        },
      });
      return terminalRuntimeFailure(err?.message || 'Claude Code failed');
    }
  },

  async reconcileAfterRestart(binding, ctx) {
    const meta = binding.runtimeMeta || {};
    await emitWorkerEvent({
      adapter: ctx.adapter,
      binding,
      agent: this.name,
      sessionId: meta.sessionId || binding.id,
      cwd: meta.projectDir || '',
      event: {
        hook_event_name: 'Stop',
        worker_event_name: 'worker.turn.complete',
        reason: 'connector.restart.reconcile',
      },
      logger: ctx.logger,
    });
    return 1;
  },

  // Friendly display name for a CC session (encoded project path →
  // last meaningful segment). Used when materializing a binding.
  formatDisplayName(session) {
    return prettyProjectName(session.project || '');
  },

  // Compute the canonical transcript path for a (projectDir, sessionId)
  // pair.
  getTranscriptPath: getClaudeTranscriptPath,

  // Adapter scan helper: friendly name from an encoded project string.
  prettyProjectName,

  // Paths + thresholds the adapter needs to discover sessions and
  // bound sync ranges.
  projectsDir: CC_PROJECTS_DIR,
  maxAgeMs: CC_MAX_AGE_MS,
};

export default claudeCodeRuntime;
