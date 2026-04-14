/**
 * OpenClaw Gateway WebSocket runtime state.
 *
 * Owns the single persistent gateway connection and the in-flight
 * promise map used by `askGateway`. Module-level closures hold the
 * state — the gateway is a singleton per agent-freeway process, so there's
 * no need for a class.
 *
 * Exported surface:
 *   askGateway(text, agentId, opts)             — ask an agent, returns
 *                                                  { text, mediaUrls }
 *   registerOpenClawChannel({ channelId, ... }) — called after an
 *                                                  OpenClaw binding is
 *                                                  available; ensures
 *                                                  the gateway connects
 *                                                  on first call
 * This module is runtime-only. It knows nothing about adapters or
 * backend channel lookups; callers inject any event forwarding they need
 * via `askGateway(..., { onEvent })`.
 */

import { WebSocket } from 'ws';
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { GATEWAY_HOST, GATEWAY_PORT, loadOpenClawConfig } from './identity.mjs';
import {
  buildOpenClawSessionKey,
  normalizeOpenClawAgentId,
  describeGatewayRequestContext,
} from './target.mjs';

// ── Module-level closure state ──────────────────────────────────────────

const openclawConfig = loadOpenClawConfig();
let gw = null;
let gwReady = false;
const pendingRequests = new Map();
let gatewayStarted = false;

// ── Connection ──────────────────────────────────────────────────────────

function connectGateway() {
  const url = `ws://${GATEWAY_HOST}:${GATEWAY_PORT}`;
  console.log(`[relay] connecting to Gateway at ${url}`);
  gw = new WebSocket(url);

  gw.on('open', () => {
    console.log('[relay] WebSocket open, waiting for challenge...');
  });

  gw.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'event' && msg.event === 'connect.challenge' && !gwReady) {
      const nonce = msg.payload?.nonce;
      const { gatewayToken, deviceId, publicKey, privateKeyPem } = openclawConfig;
      const scopes = ['operator.admin', 'operator.read', 'operator.write', 'operator.approvals', 'operator.pairing'];
      const params = {
        minProtocol: 3, maxProtocol: 3,
        client: { id: 'cli', version: '2026.3.13', platform: 'linux', mode: 'cli' },
        role: 'operator', scopes,
        auth: { token: gatewayToken },
        locale: 'en', userAgent: 'agent-freeway/0.6',
      };

      if (deviceId && privateKeyPem) {
        const privKey = createPrivateKey(privateKeyPem);
        const signedAt = Date.now();
        const payload = ['v2', deviceId, 'cli', 'cli', 'operator', scopes.join(','), String(signedAt), gatewayToken, nonce].join('|');
        const signature = sign(null, Buffer.from(payload), privKey).toString('base64url');
        params.device = { id: deviceId, publicKey, signature, signedAt, nonce };
        console.log('[relay] sending signed connect...');
      }

      gw.send(JSON.stringify({ type: 'req', id: 'connect', method: 'connect', params }));
      return;
    }

    handleGatewayMessage(msg);
  });

  gw.on('close', () => {
    console.log('[relay] Gateway connection closed, reconnecting in 5s...');
    gwReady = false;
    setTimeout(connectGateway, 5000);
  });

  gw.on('error', (err) => {
    console.error('[relay] Gateway WebSocket error:', err.message);
  });
}

function emitGatewayEvent(pending, event) {
  if (!pending || typeof pending.onEvent !== 'function') return;
  try {
    pending.onEvent({
      runId: pending.runId || null,
      agentId: pending.agentId,
      sessionKey: pending.sessionKey,
      channelId: pending.channelId,
      ...event,
    });
  } catch {}
}

function handleGatewayMessage(msg) {
  if (msg.type === 'res' && msg.id === 'connect') {
    if (msg.error) { console.error('[relay] connect failed:', msg.error); return; }
    console.log('[relay] connected to Gateway ✓');
    gwReady = true;
    return;
  }

  if (msg.type === 'event' && msg.event === 'agent') {
    const p = msg.payload || {};
    const d = p.data || {};
    const runId = p.runId;

    let pending = null;
    for (const [, req] of pendingRequests) {
      if (req.runId === runId) { pending = req; break; }
    }
    if (!pending) return;

    if (p.stream === 'assistant') {
      if (typeof d.text === 'string') pending.buffer = d.text;
      else if (typeof d.delta === 'string') pending.buffer += d.delta;
    }

    if (d.mediaUrl) pending.mediaUrls.add(d.mediaUrl);
    if (Array.isArray(d.mediaUrls)) d.mediaUrls.forEach((u) => pending.mediaUrls.add(u));

    if (p.stream === 'compaction') {
      if (d.phase === 'start') {
        emitGatewayEvent(pending, {
          hook_event_name: 'agent.compaction.start',
          phase: d.phase,
        });
      } else if (d.phase === 'end') {
        emitGatewayEvent(pending, {
          hook_event_name: 'agent.compaction.end',
          willRetry: !!d.willRetry,
          completed: !!d.completed,
          phase: d.phase,
        });
      }
    }

    if (p.stream === 'lifecycle') {
      // OpenClaw emits the human-readable error string in `data.error`
      // (NOT `data.message`). Old protocol used `message` so we keep
      // it as a fallback.
      const phaseError = typeof d.error === 'string' ? d.error : (typeof d.message === 'string' ? d.message : '');
      console.log(`[gateway] event lifecycle ${describeGatewayRequestContext(pending)} phase=${d.phase || 'unknown'} error=${JSON.stringify(phaseError)}`);
      if (d.phase === 'start') {
        emitGatewayEvent(pending, {
          hook_event_name: 'agent.run.start',
          startedAt: typeof d.startedAt === 'number' ? d.startedAt : null,
          phase: d.phase,
        });
      } else if (d.phase === 'end') {
        emitGatewayEvent(pending, {
          hook_event_name: 'agent.run.end',
          endedAt: typeof d.endedAt === 'number' ? d.endedAt : null,
          durationMs: Date.now() - pending.startedAt,
          messageLength: pending.buffer.length,
          phase: d.phase,
        });
        pending.resolve({ text: pending.buffer, mediaUrls: [...pending.mediaUrls] });
        pendingRequests.delete(pending.id);
      } else if (d.phase === 'error') {
        emitGatewayEvent(pending, {
          hook_event_name: 'agent.run.error',
          error: phaseError || 'agent error',
          durationMs: Date.now() - pending.startedAt,
          phase: d.phase,
        });
        const err = new Error(phaseError || 'agent error');
        err.gatewayKind = 'agent-error';
        pending.reject(err);
        pendingRequests.delete(pending.id);
      }
    }
  }
}

// ── Status ──────────────────────────────────────────────────────────────

/** True iff the gateway WebSocket is connected and authenticated. */
export function isGatewayReady() {
  return gwReady;
}

// ── Ask / channel target resolution ─────────────────────────────────────

export function askGateway(text, agentId = 'main', opts = {}) {
  return new Promise((resolve, reject) => {
    if (!gwReady || !gw) return reject(new Error('Gateway not connected'));

    const normalizedAgentId = normalizeOpenClawAgentId(agentId);
    const sessionKey = String(opts.sessionKey || buildOpenClawSessionKey(normalizedAgentId)).trim();
    const id = randomUUID();
    const pending = {
      id,
      channelId: normalizedAgentId,
      agentId: normalizedAgentId,
      sessionKey,
      runId: null,
      resolve,
      reject,
      buffer: '',
      mediaUrls: new Set(),
      startedAt: Date.now(),
      onEvent: typeof opts.onEvent === 'function' ? opts.onEvent : null,
    };
    console.log(`[gateway] send agent request id=${id.slice(0, 8)} ${describeGatewayRequestContext(pending)}`);
    gw.send(JSON.stringify({
      type: 'req', id, method: 'agent',
      params: {
        message: text,
        agentId: normalizedAgentId,
        sessionKey,
        deliver: false,
        idempotencyKey: randomUUID(),
      },
    }));

    pendingRequests.set(id, pending);

    const onMsg = (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'res' && msg.id === id) {
          const req = pendingRequests.get(id);
          if (req) req.runId = msg.result?.runId || msg.payload?.runId;
          console.log(`[gateway] agent response id=${id.slice(0, 8)} ${describeGatewayRequestContext(req || pending)} ok=${msg.error ? 'false' : 'true'} error=${JSON.stringify(msg.error || '')}`);
          gw.off('message', onMsg);
        }
      } catch { /* ignore */ }
    };
    gw.on('message', onMsg);

    setTimeout(() => {
      if (pendingRequests.has(id)) {
        const req = pendingRequests.get(id);
        pendingRequests.delete(id);
        console.error(`[gateway] agent request timed out id=${id.slice(0, 8)} ${describeGatewayRequestContext(req || pending)} ageMs=${Date.now() - pending.startedAt}`);
        const err = new Error('agent request timed out');
        err.gatewayKind = 'timeout';
        reject(err);
      }
    }, 5 * 60 * 1000);
  });
}

// ── Registration (adapter setup + startup) ──────────────────────────────

/**
 * Register an OpenClaw channel and connect the gateway if this is the
 * first OpenClaw binding in the current process.
 */
export function registerOpenClawChannel({ channelId, agentId }) {
  if (!gatewayStarted) {
    const normalizedAgentId = normalizeOpenClawAgentId(agentId || 'main');
    console.log(`[gateway] registered OpenClaw binding ${channelId} agentId=${normalizedAgentId}, connecting gateway...`);
    connectGateway();
    gatewayStarted = true;
  }
}
