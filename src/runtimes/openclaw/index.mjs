import { normalizeOutboundMedia } from '../../core/media/outbound.mjs';
import { reportSubprocessFailure, sendAdapterMessage, sendResult, terminalRuntimeFailure } from '../../core/runtime-support.mjs';
import { GATEWAY_HOST, GATEWAY_PORT } from './identity.mjs';
import { buildOpenClawSessionKey, normalizeOpenClawAgentId, resolveOpenClawWorkspace } from './target.mjs';
import { askGateway, isGatewayReady, registerOpenClawChannel } from './gateway.mjs';
import { addInFlight, recoverInFlightEntries, removeInFlight } from './inflight.mjs';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';

const EXT_TO_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
};

async function buildOpenClawImagePrompt(inbound) {
  const mediaDir = '/tmp/openclaw/ticlawk-media';
  mkdirSync(mediaDir, { recursive: true });
  const successful = [];

  for (const item of inbound.media || []) {
    if (item.kind === 'local_path' && item.value && existsSync(item.value)) {
      successful.push({
        path: item.value,
        mime: item.mime || EXT_TO_MIME[extname(item.value).toLowerCase()] || 'application/octet-stream',
        source: item.value,
      });
      continue;
    }
    if (item.kind !== 'remote_url' || !item.value) continue;
    const guessedExt = extname(item.value.split('?')[0] || '').toLowerCase() || '.jpg';
    const localPath = `${mediaDir}/${randomUUID()}${guessedExt}`;
    try {
      const res = await fetch(item.value);
      const buf = Buffer.from(await res.arrayBuffer());
      writeFileSync(localPath, buf);
      successful.push({
        path: localPath,
        mime: item.mime || EXT_TO_MIME[guessedExt] || 'application/octet-stream',
        source: item.value,
      });
    } catch {}
  }

  const userText = (inbound.text || '').trim();
  if (successful.length === 0) {
    const fallbackList = (inbound.media || [])
      .map((item) => `[media attached: ${item.value}]`)
      .join('\n');
    return [userText, fallbackList].filter(Boolean).join('\n\n').trim() || '(image attached)';
  }

  const lines = successful.map((entry, index) => {
    const prefix = successful.length > 1
      ? `[media attached ${index + 1}/${successful.length}: `
      : '[media attached: ';
    const mimePart = entry.mime ? ` (${entry.mime})` : '';
    const sourcePart = entry.source ? ` | ${entry.source}` : '';
    return `${prefix}${entry.path}${mimePart}${sourcePart}]`;
  });

  console.log(`[openclaw] inbound image prepared count=${successful.length} firstPath=${successful[0]?.path || 'none'}`);
  return [userText, ...lines].filter(Boolean).join('\n\n').trim();
}

export const openClawRuntime = {
  name: 'openclaw',

  askGateway,

  isReady() {
    return isGatewayReady();
  },

  async resolveBinding(payload) {
    if (!payload?.agentId) {
      throw new Error('agentId is required for openclaw binding');
    }
    const agentId = normalizeOpenClawAgentId(payload.agentId);
    const workspace = String(
      payload.workdir
      || payload.projectDir
      || payload.cwd
      || resolveOpenClawWorkspace(agentId)
      || '',
    ).trim();
    const sessionKey = payload.sessionKey
      ? String(payload.sessionKey).trim()
      : buildOpenClawSessionKey(agentId);
    return {
      runtime: this.name,
      displayName: payload.name || agentId,
      runtimeMeta: {
        agentId,
        sessionKey,
        gatewayHost: GATEWAY_HOST,
        gatewayPort: GATEWAY_PORT,
        ...(workspace ? {
          workdir: workspace,
          projectDir: workspace,
          cwd: workspace,
        } : {}),
      },
    };
  },

  onBindingUpdated(binding) {
    if (binding.runtime !== this.name) return;
    registerOpenClawChannel({
      channelId: binding.id,
      agentId: binding.runtimeMeta?.agentId || binding.id,
    });
  },

  async deliverTurn(inbound, ctx) {
    const binding = ctx.getBinding(inbound.bindingId);
    if (!binding) return false;
    const adapter = ctx.adapter;
    const meta = binding.runtimeMeta || {};
    const prompt = inbound.action === 'image'
      ? await buildOpenClawImagePrompt(inbound)
      : (inbound.text || '').trim();
    const agentId = normalizeOpenClawAgentId(meta.agentId || binding.id);
    const sessionId = String(meta.sessionKey || buildOpenClawSessionKey(agentId)).trim();

    if (inbound.messageId) {
      addInFlight({
        messageId: inbound.messageId,
        bindingId: binding.id,
        sentAt: Date.now(),
      });
    }

    try {
      const result = await askGateway(prompt, agentId, {
        sessionKey: sessionId,
        onEvent: (event) => {
          if (typeof adapter.emitEvent !== 'function') return;
          void adapter.emitEvent(binding, {
            agent: this.name,
            sessionId,
            cwd: '',
            event,
          });
        },
      });
      await sendResult(adapter, binding, inbound, {
        ...result,
        media: normalizeOutboundMedia(result),
      });
      return true;
    } catch (err) {
      if (typeof adapter.emitEvent === 'function') {
        await adapter.emitEvent(binding, {
          agent: this.name,
          sessionId,
          cwd: '',
          event: {
            hook_event_name: 'agent.run.error',
            error: err?.message || 'OpenClaw failed',
            durationMs: 0,
            phase: 'error',
            reply_to_message_id: inbound.messageId || null,
            turn_id: inbound.messageId || null,
          },
        }).catch(() => {});
      }
      await reportSubprocessFailure({
        adapter,
        binding,
        inbound,
        runtimeName: `OpenClaw ${binding.displayName || binding.id}`,
        info: {
          ok: false,
          durationMs: 0,
          kind: err.gatewayKind === 'timeout' ? 'gateway-timeout' : 'gateway-error',
          errorMessage: err.message,
        },
      });
      return terminalRuntimeFailure(err?.message || 'OpenClaw failed');
    } finally {
      if (inbound.messageId) {
        removeInFlight(inbound.messageId);
      }
    }
  },

  async recoverInFlight(ctx) {
    const entries = recoverInFlightEntries();
    for (const entry of entries) {
      const binding = ctx.getBinding(entry.bindingId);
      if (!binding) continue;
      await sendAdapterMessage(ctx.adapter, binding, {
        type: 'assistant',
        text: '⚠️ Lost while agent-freeway restarted.\n\nThis OpenClaw message was in flight when agent-freeway restarted. Please retry your message.',
        media: [],
        replyToMessageId: entry.messageId || null,
      }).catch(() => {});
    }
    return entries.length;
  },

  async reconcileAfterRestart(binding, ctx) {
    const meta = binding.runtimeMeta || {};
    if (typeof ctx.adapter.emitEvent === 'function') {
      await ctx.adapter.emitEvent(binding, {
        agent: this.name,
        sessionId: String(meta.sessionKey || buildOpenClawSessionKey(meta.agentId || binding.id)).trim(),
        cwd: '',
        event: {
          hook_event_name: 'agent.run.end',
          reason: 'connector.restart.reconcile',
        },
      });
    }
    return 1;
  },
};

export default openClawRuntime;
