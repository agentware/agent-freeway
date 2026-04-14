#!/usr/bin/env node

/**
 * agent-freeway.mjs
 *
 * Connects local runtimes to a selected adapter.
 *
 * The daemon owns runtime lifecycle, local config, and the local control
 * HTTP surface. Each adapter owns its own setup/auth semantics,
 * inbound loop, outbound write path, and any backend-specific metadata.
 */

// IMPORTANT: import ./src/core/config.mjs FIRST so dotenv runs before any
// other import reads process.env at module-eval time.
import {
  AF_HOME,
  AF_CONFIG_PATH,
  AF_LOG_PATH,
  AF_CRASH_LOG_PATH,
  getConfiguredAdapter,
  loadPersistentConfig,
  persistConfig,
} from './src/core/config.mjs';
import { startLocalHttpServer } from './src/core/http.mjs';
import { installProcessDiagnostics } from './src/core/diagnostics.mjs';
import * as logger from './src/core/logger.mjs';
import { Bus } from './src/core/bus.mjs';
import { createAdapter } from './src/core/adapter-registry.mjs';
import { getBinding, listBindings, upsertBinding, findBindingByTarget } from './src/core/bindings/store.mjs';
import { normalizeServiceType } from './src/core/runtime-contract.mjs';
import { readPkgVersion } from './src/core/update.mjs';
import { claudeCodeRuntime } from './src/runtimes/claude-code/index.mjs';
import { codexRuntime } from './src/runtimes/codex/index.mjs';
import { openClawRuntime } from './src/runtimes/openclaw/index.mjs';
import { buildImageMessageFromInbound } from './src/core/media/inbound.mjs';

// Re-export the config-owned paths so local tooling can inspect the
// agent-freeway home/config/log locations without reaching into src/.
export {
  AF_HOME,
  AF_CONFIG_PATH,
  AF_LOG_PATH,
  AF_CRASH_LOG_PATH,
  loadPersistentConfig,
  persistConfig,
};

// ── Daemon ──────────────────────────────────────────────────────────────

const HTTP_PORT = process.env.FEED_RELAY_PORT || 8741;

// Single Bus instance for the daemon. Adapters and the inbound poller
// dispatch through it; the Bus enforces per-(runtime, channelId)
// serialization.
const bus = new Bus();

// ── Main ────────────────────────────────────────────────────────────────

let started = false;

function buildRuntimeContext() {
  const runtimeList = [
    claudeCodeRuntime,
    codexRuntime,
    openClawRuntime,
  ];
  const runtimes = Object.fromEntries(runtimeList.map((runtime) => [runtime.name, runtime]));
  return { runtimeList, runtimes };
}

function createResolveRuntimeBinding(runtimes) {
  return async (payload) => {
    const requested = normalizeServiceType(payload?.serviceType);
    const runtime = runtimes[requested];
    if (!runtime?.resolveBinding) {
      throw new Error(`runtime does not support binding resolution: ${requested}`);
    }
    return runtime.resolveBinding(payload);
  };
}

function createUpsertBindingWithSync(runtimes, adapter) {
  return async (binding) => {
    const nextBinding = await upsertBinding(binding);
    const runtime = nextBinding?.runtime ? runtimes[nextBinding.runtime] : null;
    if (typeof runtime?.onBindingUpdated === 'function') {
      await runtime.onBindingUpdated(nextBinding, { adapter, logger });
    }
    if (typeof adapter.syncBinding === 'function') {
      await adapter.syncBinding(nextBinding);
    }
    return nextBinding;
  };
}

function createCacheBinding(runtimes, getAdapter) {
  return async (binding) => {
    const nextBinding = await upsertBinding(binding);
    const runtime = nextBinding?.runtime ? runtimes[nextBinding.runtime] : null;
    const adapter = getAdapter();
    if (typeof runtime?.onBindingUpdated === 'function') {
      await runtime.onBindingUpdated(nextBinding, { adapter, logger });
    }
    return nextBinding;
  };
}

function createBaseRuntimeCtx(runtimes, cacheBinding, upsertBindingWithSync) {
  return {
    runtimes,
    getBinding,
    listBindings,
    cacheBinding,
    upsertBinding: upsertBindingWithSync,
    buildImageMessageFromInbound,
    logger,
  };
}

function createAdapterContext(baseRuntimeCtx, resolveRuntimeBinding) {
  return {
    bus,
    ...baseRuntimeCtx,
    findBindingByTarget,
    resolveRuntimeBinding,
  };
}

function printBanner(adapter) {
  const version = readPkgVersion() || 'unknown';
  console.log('╔══════════════════════════════════════╗');
  console.log(`║  agent-freeway  v${version.padEnd(15).slice(0, 15)}║`);
  console.log('╚══════════════════════════════════════╝');
  console.log(`[agent-freeway] adapter: ${adapter.id}`);
  if (adapter.id === 'ticlawk') {
    console.log(`[agent-freeway] API: ${process.env.TICLAWK_API_URL || 'https://ticlawk.com'}`);
  }
}

function registerRuntimeHandlers(runtimeList, baseRuntimeCtx, adapter) {
  for (const runtime of runtimeList) {
    bus.registerRuntime(runtime.name, async (inbound) => {
      return runtime.deliverTurn(inbound, {
        adapter,
        ...baseRuntimeCtx,
      });
    });
  }
}

async function replayBindings(runtimes, adapter) {
  for (const binding of listBindings()) {
    const runtime = binding.runtime ? runtimes[binding.runtime] : null;
    if (typeof runtime?.onBindingUpdated === 'function') {
      await runtime.onBindingUpdated(binding, { adapter, logger });
    }
  }
}

async function recoverAllRuntimes(runtimeList, adapter) {
  for (const runtime of runtimeList) {
    if (typeof runtime.recoverInFlight === 'function') {
      await runtime.recoverInFlight({
        adapter,
        getBinding,
      });
    }
  }
}

async function reconcileBindingsAfterRestart(runtimes, adapter) {
  for (const binding of listBindings({ adapter: adapter.id })) {
    const runtime = binding.runtime ? runtimes[binding.runtime] : null;
    if (typeof runtime?.reconcileAfterRestart === 'function') {
      await runtime.reconcileAfterRestart(binding, {
        adapter,
        logger,
      });
    }
  }
}

export async function startAgentFreeway() {
  if (started) return;
  started = true;
  installProcessDiagnostics();

  const { runtimeList, runtimes } = buildRuntimeContext();
  const resolveRuntimeBinding = createResolveRuntimeBinding(runtimes);
  const configuredAdapter = getConfiguredAdapter();
  let adapter;
  const cacheBinding = createCacheBinding(runtimes, () => adapter);
  let baseRuntimeCtx;
  let syncBinding = async (binding) => {
    if (!adapter) {
      throw new Error('adapter not initialized');
    }
    return upsertBinding(binding);
  };
  baseRuntimeCtx = createBaseRuntimeCtx(runtimes, cacheBinding, (binding) => syncBinding(binding));
  adapter = createAdapter(
    configuredAdapter,
    createAdapterContext(baseRuntimeCtx, resolveRuntimeBinding)
  );
  syncBinding = createUpsertBindingWithSync(runtimes, adapter);
  baseRuntimeCtx = createBaseRuntimeCtx(runtimes, cacheBinding, (binding) => syncBinding(binding));

  printBanner(adapter);
  if (typeof adapter.refreshBindings === 'function') {
    await adapter.refreshBindings();
  }
  registerRuntimeHandlers(runtimeList, baseRuntimeCtx, adapter);
  await replayBindings(runtimes, adapter);
  startLocalHttpServer({ port: HTTP_PORT, adapter });
  await recoverAllRuntimes(runtimeList, adapter);
  await reconcileBindingsAfterRestart(runtimes, adapter);
  await adapter.start();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startAgentFreeway();
}
