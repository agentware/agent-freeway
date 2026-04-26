import { Bus } from './bus.mjs';
import { getConfiguredAdapter } from './config.mjs';
import { createAdapter } from './adapter-registry.mjs';
import { getBinding, listBindings, upsertBinding, findBindingByTarget } from './bindings/store.mjs';
import { normalizeServiceType } from './runtime-contract.mjs';
import * as logger from './logger.mjs';
import { buildImageMessageFromInbound } from './media/inbound.mjs';
import { claudeCodeRuntime } from '../runtimes/claude-code/index.mjs';
import { codexRuntime } from '../runtimes/codex/index.mjs';
import { openClawRuntime } from '../runtimes/openclaw/index.mjs';

function buildRuntimeContext() {
  const runtimeList = [
    claudeCodeRuntime,
    codexRuntime,
    openClawRuntime,
  ];
  const runtimes = Object.fromEntries(runtimeList.map((runtime) => [runtime.name, runtime]));
  return { runtimes };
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

export function createAgentFreewayController(adapterId = getConfiguredAdapter()) {
  const { runtimes } = buildRuntimeContext();
  const resolveRuntimeBinding = createResolveRuntimeBinding(runtimes);
  let adapter;
  const cacheBinding = createCacheBinding(runtimes, () => adapter);
  let syncBinding = async (binding) => {
    if (!adapter) {
      throw new Error('adapter not initialized');
    }
    return upsertBinding(binding);
  };

  adapter = createAdapter(adapterId, {
    bus: new Bus(),
    runtimes,
    getBinding,
    listBindings,
    findBindingByTarget,
    resolveRuntimeBinding,
    cacheBinding: (binding) => cacheBinding(binding),
    upsertBinding: (binding) => syncBinding(binding),
    buildImageMessageFromInbound,
    logger,
  });
  syncBinding = createUpsertBindingWithSync(runtimes, adapter);

  return { adapter };
}

export async function runAgentFreewayConnect(payload) {
  const adapterId = payload?.adapter || getConfiguredAdapter();
  const { adapter } = createAgentFreewayController(adapterId);
  if (typeof adapter.connect !== 'function') {
    return {
      statusCode: 405,
      body: {
        ok: false,
        error: `${adapterId} does not support connect`,
      },
    };
  }
  return adapter.connect({
    ...payload,
    adapter: adapterId,
  });
}
