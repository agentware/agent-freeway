import { getStreamingMode } from './config.mjs';
import { stripMediaPathReferences } from './media/outbound.mjs';

const ERROR_MAX_CHARS = 500;
const DEFAULT_DELTA_FLUSH_MS = 250;
const DEFAULT_DELTA_FLUSH_CHARS = 64;

function truncateError(text) {
  if (!text) return null;
  const trimmed = String(text).trim();
  if (trimmed.length <= ERROR_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, ERROR_MAX_CHARS)}…`;
}

export function shouldStreamRuntime(runtimeName, runtime) {
  return Boolean(runtime?.runTurnStream) && getStreamingMode(runtimeName);
}

export async function sendAdapterMessage(adapter, binding, payload) {
  await adapter.send(binding, payload);
}

export async function sendResult(adapter, binding, inbound, result) {
  if (!result?.text && (!result?.mediaUrls || result.mediaUrls.length === 0)) return;
  const mediaPaths = [
    ...(Array.isArray(result?.mediaUrls) ? result.mediaUrls : []),
    ...(Array.isArray(result?.media) ? result.media.filter((item) => item?.kind === 'local_path').map((item) => item.value) : []),
  ];
  await sendAdapterMessage(adapter, binding, {
    type: 'assistant',
    text: stripMediaPathReferences(result.text || '', mediaPaths),
    media: result.media || [],
    turnId: inbound.messageId || result?.turnId || null,
    replyToMessageId: inbound.messageId || null,
  });
}

export async function reportSubprocessFailure({ adapter, binding, inbound, runtimeName, info }) {
  if (!info || info.ok) return;
  const seconds = ((info.durationMs || 0) / 1000).toFixed(1);
  let summary;
  if (info.kind === 'killed') {
    summary = `⚠️ ${runtimeName} was killed by signal ${info.signal} after ${seconds}s.`;
  } else if (info.kind === 'spawn-failed') {
    summary = `⚠️ ${runtimeName} failed to spawn: ${info.error || 'unknown error'}.`;
  } else if (info.kind === 'gateway-timeout') {
    summary = `⚠️ ${runtimeName} did not respond after ${seconds}s (timeout).`;
  } else if (info.kind === 'gateway-error') {
    summary = `⚠️ ${runtimeName} returned an error after ${seconds}s.`;
  } else if (typeof info.code === 'number') {
    summary = `⚠️ ${runtimeName} exited with code ${info.code} after ${seconds}s.`;
  } else {
    summary = `⚠️ ${runtimeName} failed after ${seconds}s.`;
  }
  const detail = truncateError(info.errorMessage);
  const text = detail ? `${summary}\n\n${detail}` : `${summary}\n\nCheck ~/.agent-freeway/agent-freeway.log on the host for details.`;
  await sendAdapterMessage(adapter, binding, {
    type: 'assistant',
    text,
    media: [],
    turnId: inbound?.messageId || null,
    replyToMessageId: inbound?.messageId || null,
  });
}

export function terminalRuntimeFailure(reason = 'runtime failure') {
  return {
    ok: false,
    terminal: true,
    reason,
  };
}

export function isTerminalRuntimeFailure(result) {
  return Boolean(result && typeof result === 'object' && result.ok === false && result.terminal === true);
}

export async function updateBindingRuntimeMeta(ctx, binding, runtimeMetaPatch, extra = {}) {
  return ctx.upsertBinding({
    ...binding,
    runtimeMeta: {
      ...binding.runtimeMeta,
      ...runtimeMetaPatch,
    },
    ...extra,
  });
}

export function createDeltaAggregator({
  flushDelta,
  flushMs = DEFAULT_DELTA_FLUSH_MS,
  flushChars = DEFAULT_DELTA_FLUSH_CHARS,
}) {
  let buffer = '';
  let pendingMeta = null;
  let timer = null;
  let flushChain = Promise.resolve();

  const clearTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  const startFlush = () => {
    if (!buffer || typeof flushDelta !== 'function') return flushChain;
    const text = buffer;
    const meta = pendingMeta || {};
    buffer = '';
    pendingMeta = null;
    clearTimer();
    flushChain = flushChain
      .catch(() => {})
      .then(() => flushDelta({ text, ...meta }));
    return flushChain;
  };

  const scheduleFlush = () => {
    if (!buffer || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void startFlush();
    }, flushMs);
    timer.unref?.();
  };

  return {
    push(text, meta = {}) {
      const normalized = typeof text === 'string' ? text : '';
      if (!normalized) return;

      const nextMeta = {
        sessionId: meta.sessionId || null,
        turnId: meta.turnId || null,
        cwd: meta.cwd || '',
      };

      const sameContext = !pendingMeta
        || (
          pendingMeta.sessionId === nextMeta.sessionId
          && pendingMeta.turnId === nextMeta.turnId
          && pendingMeta.cwd === nextMeta.cwd
        );

      if (!sameContext && buffer) {
        void startFlush();
      }

      pendingMeta = nextMeta;
      buffer += normalized;

      if (buffer.length >= flushChars) {
        void startFlush();
        return;
      }

      scheduleFlush();
    },

    async flush() {
      clearTimer();
      await startFlush();
    },
  };
}
