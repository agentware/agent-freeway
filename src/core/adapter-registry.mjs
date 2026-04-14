import {
  createTiclawkAdapter,
  getTiclawkAuthHelp,
  runTiclawkAuth,
} from '../adapters/ticlawk/index.mjs';
import {
  createTelegramAdapter,
  getTelegramAuthHelp,
  runTelegramAuth,
} from '../adapters/telegram/index.mjs';

const FACTORIES = {
  ticlawk: createTiclawkAdapter,
  telegram: createTelegramAdapter,
};

const AUTH_HANDLERS = {
  ticlawk: {
    help: getTiclawkAuthHelp,
    run: runTiclawkAuth,
  },
  telegram: {
    help: getTelegramAuthHelp,
    run: runTelegramAuth,
  },
};

export function createAdapter(adapterId, ctx) {
  const factory = FACTORIES[adapterId];
  if (!factory) {
    throw new Error(`unsupported adapter: ${adapterId}`);
  }
  return factory(ctx);
}

export function getAdapterAuthHelp(adapterId) {
  const handler = AUTH_HANDLERS[adapterId];
  if (!handler?.help) {
    throw new Error(`unsupported adapter: ${adapterId}`);
  }
  return handler.help();
}

export async function runAdapterAuth(adapterId, rawArgs) {
  const handler = AUTH_HANDLERS[adapterId];
  if (!handler?.run) {
    throw new Error(`unsupported adapter: ${adapterId}`);
  }
  return handler.run(rawArgs);
}
