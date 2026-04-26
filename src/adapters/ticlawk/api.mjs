/**
 * ticlawk adapter — HTTP API client.
 *
 * Thin wrapper around `ticlawk.com/api/*` (override with `TICLAWK_API_URL`).
 * Only depends on a `tk_` connector bearer API key from
 * `process.env.TICLAWK_CONNECTOR_API_KEY`.
 * No direct Supabase access.
 */

import { loadPersistentConfig } from '../../core/config.mjs';
import { debugError, debugLog } from '../../core/logger.mjs';

function getApiUrl() {
  const config = loadPersistentConfig();
  return process.env.TICLAWK_API_URL || config.TICLAWK_API_URL || 'https://ticlawk.com';
}

function getApiKey() {
  const config = loadPersistentConfig();
  return process.env.TICLAWK_CONNECTOR_API_KEY || config.TICLAWK_CONNECTOR_API_KEY || '';
}

// Channel event writes must preserve per-channel order while still allowing
// different channels to proceed concurrently.
const channelEventQueues = new Map(); // channelId -> Promise

function shortId(value) {
  return value ? String(value).slice(0, 8) : null;
}

async function apiFetch(path, opts = {}) {
  const url = `${getApiUrl()}${path}`;
  const res = await fetch(url, {
    ...opts,
    headers: {
      'Authorization': `Bearer ${getApiKey()}`,
      ...(opts.body && !(opts.body instanceof FormData) ? {'Content-Type': 'application/json'} : {}),
      ...opts.headers,
    },
    signal: AbortSignal.timeout(opts.timeout || 15000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg;
    try { msg = JSON.parse(text).error; } catch { msg = text; }
    throw new Error(`API ${res.status}: ${msg || res.statusText}`);
  }

  return res.json();
}

// ── Channels ──

export async function getChannels() {
  const { data } = await apiFetch('/api/channels');
  return data || [];
}

export async function getChannel(id) {
  const { data } = await apiFetch(`/api/channels/${id}`);
  return data;
}

export async function updateChannel(id, updates) {
  return apiFetch(`/api/channels/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export async function postRuntimeResult(body) {
  const result = await apiFetch('/api/runtime-results', {
    method: 'POST',
    body: JSON.stringify(body),
    timeout: 30000,
  });
  if (result?.matched === false) {
    throw new Error('runtime result was not matched');
  }
  return result;
}

// ── Messages ──

export async function getPendingMessages() {
  const { data } = await apiFetch('/api/messages/pending');
  return data || [];
}

export async function claimPendingMessages(owner, limit = 5, excludedChannelIds = []) {
  const { data } = await apiFetch('/api/messages/claim-pending', {
    method: 'POST',
    body: JSON.stringify({
      owner,
      limit,
      excluded_channel_ids: excludedChannelIds,
    }),
  });
  return data || [];
}

export async function syncMessages(rows) {
  return apiFetch('/api/messages/sync', {
    method: 'POST',
    body: JSON.stringify({ rows }),
  });
}

export async function claimMessage(id, owner) {
  return apiFetch(`/api/messages/${id}/claim`, {
    method: 'POST',
    body: JSON.stringify({ owner }),
  });
}

export async function releaseMessage(id, owner) {
  return apiFetch(`/api/messages/${id}/release`, {
    method: 'POST',
    body: JSON.stringify({ owner }),
  });
}

export async function completeMessage(id, owner) {
  return apiFetch(`/api/messages/${id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ owner }),
  });
}

export async function recoverClaimedMessages(owner) {
  return apiFetch('/api/messages/recover', {
    method: 'POST',
    body: JSON.stringify({ owner }),
  });
}

// ── Upload ──

export async function uploadFile(filePath, fileData, contentType) {
  const formData = new FormData();
  formData.append('file', new Blob([fileData], { type: contentType }), filePath);
  formData.append('path', filePath);
  formData.append('contentType', contentType);

  const { url } = await apiFetch('/api/upload', {
    method: 'POST',
    body: formData,
    timeout: 30000,
  });
  return url;
}

// ── Channel event pipe ──

export async function postEvent({ agent, channel_id, session_id, cwd, runtime_version, event, required = false }) {
  const queueKey = channel_id || `${agent}:${session_id || ''}`;
  const previous = channelEventQueues.get(queueKey) || Promise.resolve(null);
  const eventName = event?.worker_event_name || event?.hook_event_name || event?.event_name || 'unknown';
  const turnId = event?.turn_id || event?.reply_to_message_id || null;
  const seq = event?.event_seq ?? null;
  const deltaChars = typeof event?.delta === 'string' ? event.delta.length : null;

  const queued = previous
    .catch(() => null)
    .then(async () => {
      const startedAt = Date.now();
      try {
        const result = await apiFetch('/api/events', {
          method: 'POST',
          body: JSON.stringify({ agent, channel_id, session_id, cwd, runtime_version, event }),
          timeout: 5000,
        });
        if (required && result?.matched === false) {
          throw new Error(`event was not matched (${eventName})`);
        }
        debugLog('events', 'post.ok', {
          agent,
          channelId: channel_id,
          sessionId: shortId(session_id),
          runtimeVersion: runtime_version ?? null,
          turnId: shortId(turnId),
          eventName,
          seq,
          deltaChars,
          durationMs: Date.now() - startedAt,
        });
        return result;
      } catch (err) {
        debugError('events', 'post.failed', {
          agent,
          channelId: channel_id,
          sessionId: shortId(session_id),
          runtimeVersion: runtime_version ?? null,
          turnId: shortId(turnId),
          eventName,
          seq,
          deltaChars,
          durationMs: Date.now() - startedAt,
          error: err?.message || 'unknown error',
        });
        if (required) {
          throw err;
        }
        // Best-effort by default. Callers that need a hard failure set
        // `required: true` (used for the final reply path).
        return null;
      }
    });

  channelEventQueues.set(queueKey, queued);
  queued.finally(() => {
    if (channelEventQueues.get(queueKey) === queued) {
      channelEventQueues.delete(queueKey);
    }
  });

  return queued;
}

// ── Pair (no auth needed) ──

export async function pair(payload) {
  const url = `${getApiUrl()}/dispatch`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'pair', ...payload }),
    signal: AbortSignal.timeout(15000),
  });
  return res.json();
}
