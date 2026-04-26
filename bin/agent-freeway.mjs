#!/usr/bin/env node

import { request } from 'node:http';
import { installProcessDiagnostics } from '../src/core/diagnostics.mjs';
import {
  AF_ADAPTER_KEY,
  getConfiguredAdapter,
  loadPersistentConfig,
  getStreamingConfigView,
  LEGACY_TICLAWK_API_KEY,
  normalizeAdapterConfigTarget,
  normalizeAdapterName,
  normalizeStreamingTarget,
  persistConfig,
  SUPPORTED_ADAPTERS,
  TICLAWK_CONNECTOR_API_KEY,
} from '../src/core/config.mjs';
import { parseOptionArgs } from '../src/core/argv.mjs';
import { getAdapterAuthHelp, runAdapterAuth } from '../src/core/adapter-registry.mjs';
import { runAgentFreewayConnect } from '../src/core/agent-freeway-control.mjs';
import { normalizeServiceType } from '../src/core/runtime-contract.mjs';
import { runSelfUpdate, readPkgVersion } from '../src/core/update.mjs';

const AGENT_FREEWAY_PORT = Number(process.env.FEED_RELAY_PORT || 8741);

function getUsageText() {
  return `agent-freeway

Usage:
  agent-freeway help
  agent-freeway help <command>
  agent-freeway start
  agent-freeway health
  agent-freeway config
  agent-freeway config get <adapter|streaming...|telegram.bot-token|ticlawk.connector-api-key|ticlawk.api-url>
  agent-freeway config set <adapter|streaming...|telegram.bot-token|ticlawk.connector-api-key|ticlawk.api-url> <value>
  agent-freeway auth <adapter> [adapter-auth-args...]
  agent-freeway connect [--adapter <adapter>] [--session-id <id>] --workdir <dir>
  agent-freeway connect [--adapter <adapter>] --type codex [--session-id <id>] --workdir <dir> [--name <name>]
  agent-freeway connect [--adapter <adapter>] --type openclaw --agent-id <id> [--name <name>]
  agent-freeway update [-y]
  agent-freeway version

Commands:
  auth     store adapter-specific auth/setup input locally
  connect  connect the selected adapter to a local runtime

Config examples:
  agent-freeway config get adapter
  agent-freeway config set adapter telegram
  agent-freeway config set adapter ticlawk
  agent-freeway config set streaming off
  agent-freeway config set streaming.codex default
  agent-freeway config set telegram.bot-token <bot-token>   # advanced/manual
  agent-freeway config set ticlawk.connector-api-key <key>   # advanced/manual
  agent-freeway config set ticlawk.api-url <api-url>        # advanced/manual

Examples:
  agent-freeway auth telegram --bot-token <bot-token>
  agent-freeway auth ticlawk --code <6-digit-code>
  agent-freeway connect --adapter telegram --workdir /path/to/project
  agent-freeway connect --adapter telegram --session-id <claude-session-id>
  agent-freeway connect --adapter ticlawk --type codex --workdir /path/to/project
`;
}

function getAuthHelp() {
  return `agent-freeway auth

Use \`auth\` to store adapter-specific auth/setup input locally.
Adapter-specific args live after \`--\` so new adapters can define their own flags
without changing the top-level CLI.

Examples:
  agent-freeway auth telegram --bot-token <bot-token>
  agent-freeway auth ticlawk --code <6-digit-code>

Per-adapter help:
  agent-freeway auth telegram --help
  agent-freeway auth ticlawk --help
`;
}

function getConnectHelp() {
  return `agent-freeway connect

Use \`connect\` to connect the selected adapter to a local runtime.
Run \`auth\` for that adapter first.

Examples:
  agent-freeway connect --adapter telegram --workdir /path/to/project
  agent-freeway connect --adapter telegram --session-id <claude-session-id>
  agent-freeway connect --adapter ticlawk --type codex --workdir /path/to/project
  agent-freeway connect --adapter telegram --type openclaw --agent-id main
`;
}

function printUsage() {
  console.log(getUsageText());
}

function printHelp(helpPath, args = {}) {
  const [head] = helpPath;
  if (!head) {
    printUsage();
    return;
  }
  if (head === 'auth') {
    const adapterValue = helpPath[1] || args._?.[1];
    if (adapterValue) {
      console.log(getAdapterAuthHelp(requireAdapter(adapterValue)));
      return;
    }
    console.log(getAuthHelp());
    return;
  }
  if (head === 'connect') {
    console.log(getConnectHelp());
    return;
  }
  printUsage();
}

function formatStreamingValue(value, inherited = false) {
  const text = value ? 'on' : 'off';
  return inherited ? `default(${text})` : text;
}

function parseConfigBoolean(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(normalized)) return '1';
  if (['0', 'false', 'off', 'no'].includes(normalized)) return '0';
  if (normalized === 'default') return null;
  return undefined;
}

function printConfigView(config = loadPersistentConfig()) {
  console.log(`adapter=${getConfiguredAdapter(config)}`);
  const view = getStreamingConfigView(config);
  console.log(`streaming=${formatStreamingValue(view.streaming.value, view.streaming.inherited)}`);
  console.log(`streaming.claude_code=${formatStreamingValue(view['streaming.claude_code'].value, view['streaming.claude_code'].inherited)}`);
  console.log(`streaming.codex=${formatStreamingValue(view['streaming.codex'].value, view['streaming.codex'].inherited)}`);
  console.log(`telegram.bot-token=${config.TELEGRAM_BOT_TOKEN ? 'set' : 'unset'}`);
  console.log(`ticlawk.connector-api-key=${config[TICLAWK_CONNECTOR_API_KEY] || config[LEGACY_TICLAWK_API_KEY] ? 'set' : 'unset'}`);
  console.log(`ticlawk.api-url=${config.TICLAWK_API_URL || ''}`);
}

function getLocal(path) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: AGENT_FREEWAY_PORT, path, method: 'GET' },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          try {
            resolve({
              statusCode: res.statusCode || 0,
              body: data ? JSON.parse(data) : {},
            });
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function formatSecretConfigValue(configKey, value) {
  if (configKey === 'TELEGRAM_BOT_TOKEN' || configKey === TICLAWK_CONNECTOR_API_KEY || configKey === LEGACY_TICLAWK_API_KEY) {
    return value ? 'set' : 'unset';
  }
  return value || '';
}

function requireAdapter(value) {
  const adapterId = normalizeAdapterName(value);
  if (!adapterId) {
    const supported = SUPPORTED_ADAPTERS.join(', ');
    console.error(`invalid adapter: ${value || ''} (supported: ${supported})`);
    process.exit(1);
  }
  return adapterId;
}

function getConnectAdapter(value) {
  if (value === undefined || value === null || value === '') {
    return getConfiguredAdapter();
  }
  return requireAdapter(value);
}

function buildConnectPayload(args) {
  const serviceType = normalizeServiceType(args.type);
  const workdir = args.workdir || args.cwd || args['project-dir'];
  if (!serviceType) {
    console.error(`invalid runtime type: ${args.type}`);
    process.exit(1);
  }

  if (serviceType === 'openclaw') {
    return {
      adapter: getConnectAdapter(args.adapter),
      serviceType,
      agentId: args['agent-id'],
      name: args.name || args['agent-id'],
    };
  }

  return {
    adapter: getConnectAdapter(args.adapter),
    serviceType,
    sessionId: args['session-id'],
    ...(workdir ? { workdir } : {}),
    ...(args.name ? { name: args.name } : {}),
  };
}

function validateConnectPayload(payload) {
  if (payload.serviceType === 'openclaw' && !payload.agentId) {
    console.error('--agent-id is required for openclaw connect');
    process.exit(1);
  }
  if (payload.serviceType !== 'openclaw' && !payload.sessionId && !payload.workdir) {
    const runtimeName = payload.serviceType === 'codex' ? 'Codex' : 'Claude Code';
    console.error(`either --session-id or --workdir is required for ${runtimeName} connect`);
    process.exit(1);
  }
}

function printCommandResult(result) {
  if (result?.body?.help) {
    console.log(result.body.help);
    return;
  }
  console.log(JSON.stringify(result?.body || {}, null, 2));
}

async function main() {
  const rawArgv = process.argv.slice(2);
  const args = parseOptionArgs(rawArgv);
  const command = args._[0] || 'start';

  if (command === 'help' || args.help || args.h) {
    const helpPath = command === 'help' ? args._.slice(1) : args._;
    printHelp(helpPath, args);
    return;
  }

  if (command === 'version' || args.version) {
    console.log(readPkgVersion());
    return;
  }

  if (command === 'start') {
    installProcessDiagnostics();
    const { startAgentFreeway } = await import('../agent-freeway.mjs');
    await startAgentFreeway();
    return;
  }

  if (command === 'health') {
    const res = await getLocal('/health');
    console.log(JSON.stringify(res.body, null, 2));
    process.exitCode = res.statusCode >= 400 ? 1 : 0;
    return;
  }

  if (command === 'config') {
    const subcommand = args._[1];
    const config = loadPersistentConfig();
    if (!subcommand) {
      printConfigView(config);
      return;
    }

    if (subcommand === 'get') {
      const key = args._[2];
      if (key === 'adapter') {
        console.log(getConfiguredAdapter(config));
        return;
      }
      const adapterTarget = normalizeAdapterConfigTarget(key);
      if (adapterTarget) {
        console.log(formatSecretConfigValue(adapterTarget.configKey, config[adapterTarget.configKey]));
        return;
      }
      const target = normalizeStreamingTarget(key);
      if (!target) {
        console.error(`unknown config key: ${key || ''}`);
        process.exit(1);
      }
      const view = getStreamingConfigView();
      const current = view[target.key];
      console.log(formatStreamingValue(current.value, current.inherited));
      return;
    }

    if (subcommand === 'set') {
      const key = args._[2];
      const rawValue = args._[3];
      if (key === 'adapter') {
        if (!rawValue) {
          console.error('config set adapter requires a value');
          process.exit(1);
        }
        const adapterId = requireAdapter(rawValue);
        persistConfig({ [AF_ADAPTER_KEY]: adapterId });
        console.log(`adapter=${adapterId}`);
        return;
      }
      const adapterTarget = normalizeAdapterConfigTarget(key);
      if (adapterTarget) {
        if (!rawValue) {
          console.error(`config set ${key} requires a value`);
          process.exit(1);
        }
        persistConfig({ [adapterTarget.configKey]: rawValue });
        console.log(`${adapterTarget.key}=${formatSecretConfigValue(adapterTarget.configKey, rawValue)}`);
        return;
      }
      const target = normalizeStreamingTarget(key);
      if (!target) {
        console.error(`unknown config key: ${key || ''}`);
        process.exit(1);
      }
      if (!rawValue) {
        console.error('config set requires a value');
        process.exit(1);
      }
      const parsedValue = parseConfigBoolean(rawValue);
      if (parsedValue === undefined) {
        console.error(`invalid config value: ${rawValue}`);
        process.exit(1);
      }
      persistConfig({ [target.configKey]: parsedValue });
      const view = getStreamingConfigView(loadPersistentConfig());
      const currentKey = target.key;
      const current = view[currentKey];
      console.log(`${currentKey}=${formatStreamingValue(current.value, current.inherited)}`);
      return;
    }

    console.error(`unknown config subcommand: ${subcommand}`);
    process.exit(1);
  }

  if (command === 'update') {
    await runSelfUpdate(Boolean(args.y || args.yes));
    return;
  }

  if (command === 'auth') {
    if (args.help || args.h) {
      printHelp(['auth'], args);
      return;
    }
    const adapterId = requireAdapter(args._[1]);
    const adapterArgv = rawArgv.slice(2);
    const res = await runAdapterAuth(adapterId, adapterArgv);
    printCommandResult(res);
    process.exitCode = res.statusCode >= 400 ? 1 : 0;
    return;
  }

  if (command === 'connect') {
    if (args.help || args.h) {
      console.log(getConnectHelp());
      return;
    }
    const payload = buildConnectPayload(args);
    validateConnectPayload(payload);
    const res = await runAgentFreewayConnect(payload);
    printCommandResult(res);
    process.exitCode = res.statusCode >= 400 ? 1 : 0;
    return;
  }

  printUsage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message || String(err));
  process.exit(1);
});
