import { createHash } from 'node:crypto';

const workerEventSeq = new Map();
const DELTA_LOG_PREVIEW_CHARS = 48;

function shortId(value) {
  return value ? String(value).slice(0, 8) : null;
}

function hashText(text) {
  return createHash('sha1').update(String(text)).digest('hex').slice(0, 12);
}

function previewDelta(text) {
  const normalized = String(text).replace(/\n/g, '\\n');
  if (normalized.length <= DELTA_LOG_PREVIEW_CHARS) return normalized;
  return normalized.slice(0, DELTA_LOG_PREVIEW_CHARS) + '…';
}

function nextWorkerEventMeta({ agent, sessionId, turnId }) {
  const key = `${agent}:${sessionId || ''}:${turnId || 'session'}`;
  const seq = (workerEventSeq.get(key) || 0) + 1;
  workerEventSeq.set(key, seq);
  return {
    key,
    seq,
    originTs: new Date().toISOString(),
  };
}

function clearWorkerEventMeta(key) {
  if (!key) return;
  workerEventSeq.delete(key);
}

export async function emitWorkerEvent({ adapter, binding, agent, sessionId, cwd = '', turnId = null, replyToMessageId = null, event, logger }) {
  if (!sessionId || typeof adapter.emitEvent !== 'function') return;
  const eventName = event?.worker_event_name || event?.hook_event_name || 'unknown';
  const logicalTurnId = replyToMessageId || turnId || event?.turn_id || null;
  const { key, seq, originTs } = nextWorkerEventMeta({ agent, sessionId, turnId: logicalTurnId });
  const enrichedEvent = {
    ...event,
    turn_id: logicalTurnId,
    reply_to_message_id: replyToMessageId || null,
    event_seq: seq,
    origin_ts: originTs,
  };
  if (typeof event?.delta === 'string' && event.delta) {
    enrichedEvent.delta_chars = event.delta.length;
    enrichedEvent.delta_hash = hashText(event.delta);
    logger?.debugLog?.('events', 'delta.recv', {
      bindingId: binding.id,
      agent,
      sessionId: shortId(sessionId),
      turnId: shortId(logicalTurnId),
      seq,
      chars: event.delta.length,
      hash: enrichedEvent.delta_hash,
      preview: previewDelta(event.delta),
    });
  } else {
    logger?.debugLog?.('events', 'event.recv', {
      bindingId: binding.id,
      agent,
      sessionId: shortId(sessionId),
      turnId: shortId(logicalTurnId),
      seq,
      eventName,
    });
  }
  await adapter.emitEvent(binding, {
    agent,
    sessionId,
    cwd,
    event: enrichedEvent,
  });
  if (eventName === 'worker.turn.complete' || eventName === 'worker.turn.error') {
    clearWorkerEventMeta(key);
  }
}
