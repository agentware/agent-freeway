import { parseOptionArgs } from '../../core/argv.mjs';
import { AF_ADAPTER_KEY, LEGACY_TICLAWK_API_KEY, loadPersistentConfig, persistConfig, TICLAWK_CONNECTOR_API_KEY } from '../../core/config.mjs';
import { getHostId } from '../../core/host-id.mjs';
import { debugError, debugLog } from '../../core/logger.mjs';
import { isTerminalRuntimeFailure } from '../../core/runtime-support.mjs';
import { resolveOpenClawWorkspace } from '../../runtimes/openclaw/target.mjs';
import * as api from './api.mjs';
import { processAndSaveResult } from './cards.mjs';
import { persistApiCredential } from './credentials.mjs';

function connectError(statusCode, error) {
  return { statusCode, body: { ok: false, error } };
}

function normalizeInboundMessage(msg) {
  const media = Array.isArray(msg.media_urls)
    ? msg.media_urls.map((url) => ({ kind: 'remote_url', value: url }))
    : [];
  const messageId = msg.id || msg.message_id || null;
  return {
    bindingId: msg.channel_id || '',
    messageId,
    text: msg.text || '',
    action: msg.action || (media.length > 0 ? 'image' : 'task'),
    media,
    raw: {
      ...msg,
      id: messageId,
    },
  };
}

function getBindingSessionId(binding) {
  return binding?.runtimeMeta?.sessionId || binding?.runtimeMeta?.sessionKey || binding?.runtimeMeta?.agentId || binding?.id || null;
}

function getWorkdir(meta = {}) {
  return String(meta.workdir || meta.projectDir || meta.cwd || '').trim();
}

function getRuntimeVersion(bindingOrMeta) {
  const value = bindingOrMeta?.runtimeMeta?.runtimeVersion ?? bindingOrMeta?.runtimeVersion ?? bindingOrMeta?.channel_runtime_version ?? null;
  return Number.isInteger(value) ? Number(value) : null;
}

function buildSyncableRuntimeMeta(binding) {
  const meta = (binding?.runtimeMeta && typeof binding.runtimeMeta === 'object')
    ? { ...binding.runtimeMeta }
    : {};
  delete meta.runtimeVersion;
  return Object.keys(meta).length > 0 ? meta : null;
}

function buildBindingFromClaimedMessage(msg) {
  const runtime = msg.channel_service_type;
  const sourceMeta = (msg.channel_meta && typeof msg.channel_meta === 'object') ? { ...msg.channel_meta } : {};
  const fallbackWorkdir = runtime === 'openclaw' && sourceMeta.agentId
    ? resolveOpenClawWorkspace(sourceMeta.agentId)
    : '';
  const workdir = getWorkdir(sourceMeta) || fallbackWorkdir;
  if (workdir) {
    sourceMeta.workdir = workdir;
    sourceMeta.projectDir = sourceMeta.projectDir || workdir;
    sourceMeta.cwd = sourceMeta.cwd || workdir;
  }
  const runtimeVersion = Number.isInteger(msg.channel_runtime_version) ? Number(msg.channel_runtime_version) : 0;

  return {
    id: msg.channel_id,
    adapter: 'ticlawk',
    targetKey: msg.channel_id,
    targetMeta: {
      channelId: msg.channel_id,
      channelKind: 'agent',
    },
    runtime,
    runtimeMeta: {
      ...sourceMeta,
      runtimeVersion,
    },
    displayName: msg.channel_display_name || msg.channel_name || msg.channel_id,
    status: msg.channel_status || 'connected',
  };
}

function buildBindingFromChannelSnapshot(channel) {
  return buildBindingFromClaimedMessage({
    channel_id: channel.id,
    channel_name: channel.name,
    channel_display_name: channel.display_name,
    channel_status: channel.status,
    channel_service_type: channel.service_type,
    channel_meta: channel.meta,
    channel_runtime_version: channel.runtime_version,
  });
}

export function createTiclawkAdapter(ctx) {
  const processingChannels = new Map();
  const hostId = getHostId();
  let pollTimer = null;
  let refreshTimer = null;

  async function processPendingMessagesForChannel(channelId, messages) {
    for (const msg of messages) {
      try {
        const binding = await ctx.cacheBinding(buildBindingFromClaimedMessage(msg));
        if (!binding?.runtime) {
          throw new Error('claimed message missing runtime binding');
        }

        const completed = await ctx.bus.dispatchToAgent(binding.runtime, binding.id, normalizeInboundMessage(msg));
        if (completed !== true) {
          if (isTerminalRuntimeFailure(completed)) {
            await api.completeMessage(msg.message_id, hostId);
            debugError('ticlawk', 'message.terminal-failed', {
              channelId,
              messageId: msg.message_id,
              runtime: binding.runtime,
              runtimeVersion: getRuntimeVersion(binding),
              reason: completed.reason || 'runtime terminal failure',
            });
            continue;
          }
          throw new Error('runtime did not complete turn');
        }
        await api.completeMessage(msg.message_id, hostId);
        debugLog('ticlawk', 'message.completed', {
          channelId,
          messageId: msg.message_id,
          runtime: binding.runtime,
          runtimeVersion: getRuntimeVersion(binding),
        });
      } catch (err) {
        try {
          await api.releaseMessage(msg.message_id, hostId);
        } catch (releaseErr) {
          debugError('ticlawk', 'message.release-failed', {
            channelId,
            messageId: msg.message_id,
            owner: hostId,
            runtime: msg.channel_service_type || null,
            runtimeVersion: msg.channel_runtime_version ?? null,
            error: releaseErr?.message || 'unknown error',
          });
        }
        debugError('ticlawk', 'message.dispatch-failed', {
          channelId,
          messageId: msg.message_id,
          owner: hostId,
          runtime: msg.channel_service_type || null,
          runtimeVersion: msg.channel_runtime_version ?? null,
          error: err?.message || 'unknown error',
        });
      }
    }
  }

  async function pollPendingMessages() {
    let data = [];
    try {
      data = await api.claimPendingMessages(hostId, 5, [...processingChannels.keys()]);
    } catch {
      return;
    }
    if (!Array.isArray(data) || data.length === 0) return;

    const grouped = new Map();
    for (const msg of data) {
      const channelId = msg.channel_id || '__default__';
      const bucket = grouped.get(channelId) || [];
      bucket.push(msg);
      grouped.set(channelId, bucket);
    }

    for (const [channelId, messages] of grouped.entries()) {
      if (processingChannels.has(channelId)) continue;
      const run = processPendingMessagesForChannel(channelId, messages)
        .catch(() => {})
        .finally(() => processingChannels.delete(channelId));
      processingChannels.set(channelId, run);
    }
  }

  return {
    id: 'ticlawk',

    async start() {
      try {
        const recovered = await api.recoverClaimedMessages(hostId);
        if (recovered?.recoveredCount) {
          debugLog('ticlawk', 'message.recovered', {
            recoveredCount: recovered.recoveredCount,
            hostId,
          });
        }
      } catch (err) {
        debugError('ticlawk', 'message.recover-failed', {
          hostId,
          error: err?.message || 'unknown error',
        });
      }

      await pollPendingMessages();
      pollTimer = setInterval(() => {
        void pollPendingMessages();
      }, 3000);
      refreshTimer = setInterval(() => {
        void this.refreshBindings();
      }, 30000);
    },

    async refreshBindings() {
      let channels = [];
      try {
        channels = await api.getChannels();
      } catch (err) {
        debugError('ticlawk', 'binding.refresh-failed', {
          error: err?.message || 'unknown error',
        });
        return 0;
      }

      let hydrated = 0;
      for (const channel of channels) {
        if (!channel?.id || channel?.channel_kind !== 'agent' || !channel?.service_type || !ctx.runtimes[channel.service_type]) continue;
        try {
          await ctx.cacheBinding(buildBindingFromChannelSnapshot(channel));
          hydrated += 1;
        } catch (err) {
          debugError('ticlawk', 'binding.hydrate-failed', {
            channelId: channel.id,
            error: err?.message || 'unknown error',
          });
        }
      }
      return hydrated;
    },

    async health() {
      const config = loadPersistentConfig();
      return {
        apiKey: Boolean(process.env[TICLAWK_CONNECTOR_API_KEY] || config[TICLAWK_CONNECTOR_API_KEY] || config[LEGACY_TICLAWK_API_KEY]),
        gatewayConnected: ctx.runtimes.openclaw?.isReady?.() || undefined,
      };
    },

    async connect(payload) {
      const config = loadPersistentConfig();
      const connectCode = String(payload?.code || config.TICLAWK_SETUP_CODE || '').trim();
      if (!connectCode) {
        return connectError(400, 'code is required');
      }

      try {
        const resolved = await ctx.resolveRuntimeBinding(payload);
        const runtimeMeta = resolved.runtimeMeta;
        const pairData = await api.pair({
          code: connectCode,
          name: resolved.displayName,
          serviceType: resolved.runtime,
          runtimeMeta,
        });
        if (!pairData?.ok) {
          return { statusCode: 401, body: pairData };
        }
        persistApiCredential(pairData.apiKey);

        const bindingId = pairData.channelId;
        if (!bindingId) {
          throw new Error('pair did not return channelId');
        }
        const binding = await ctx.upsertBinding({
          id: bindingId,
          adapter: 'ticlawk',
          targetKey: bindingId,
          targetMeta: { channelId: bindingId },
          runtime: resolved.runtime,
          runtimeMeta,
          displayName: resolved.displayName,
          status: 'connected',
        });
        await this.syncBinding(binding);
        return {
          statusCode: 200,
          body: {
            ok: true,
            channelId: binding.id,
            serviceType: resolved.runtime,
            name: binding.displayName,
            ...pairData,
          },
        };
      } catch (err) {
        return connectError(500, err.message);
      }
    },

    async send(binding, outbound) {
      const mediaUrls = (outbound.media || [])
        .filter((item) => item.kind === 'local_path')
        .map((item) => item.value);
      await processAndSaveResult({
        text: outbound.text || '',
        mediaUrls,
      }, {
        sessionKey: binding.id,
        agent: binding.runtime,
        sessionId: getBindingSessionId(binding),
        runtimeVersion: getRuntimeVersion(binding),
        turnId: outbound.turnId || outbound.replyToMessageId || null,
        type: outbound.type || 'agent_message',
        replyToMessageId: outbound.replyToMessageId || null,
      });
    },

    async emitEvent(binding, payload) {
      if (!payload?.event) return;
      await api.postEvent({
        agent: payload.agent,
        channel_id: binding.id,
        session_id: payload.sessionId,
        cwd: payload.cwd || '',
        runtime_version: getRuntimeVersion(binding),
        event: payload.event,
      });
    },

    async syncBinding(binding) {
      const updates = {
        status: binding.status || 'connected',
      };
      const syncableMeta = buildSyncableRuntimeMeta(binding);
      if (syncableMeta) {
        updates.meta = syncableMeta;
      }
      await api.updateChannel(binding.id, updates).catch(() => {});
    },
  };
}

export function getTiclawkAuthHelp() {
  return `agent-freeway auth ticlawk --code <6-digit-code> [--api-url <url>]

Options:
  --code <code>       6-digit setup code from the ticlawk app
  --api-url <url>     optional ticlawk API base URL override
`;
}

export async function runTiclawkAuth(rawArgs) {
  const args = parseOptionArgs(rawArgs);
  if (args.help || args.h) {
    return {
      statusCode: 200,
      body: {
        ok: true,
        help: getTiclawkAuthHelp(),
      },
    };
  }
  const code = String(args.code || '').trim();
  if (!code) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        error: 'ticlawk auth requires --code',
      },
    };
  }
  const updates = {
    [AF_ADAPTER_KEY]: 'ticlawk',
    TICLAWK_SETUP_CODE: code,
  };
  const apiUrl = String(args['api-url'] || '').trim();
  if (apiUrl) {
    updates.TICLAWK_API_URL = apiUrl;
  }
  persistConfig(updates);
  return {
    statusCode: 200,
    body: {
      ok: true,
      adapter: 'ticlawk',
      setupCode: 'set',
      apiUrl: apiUrl || undefined,
    },
  };
}
