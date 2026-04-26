/**
 * Persistent agent-freeway configuration.
 *
 * Owns the on-disk paths under ~/.agent-freeway/ and the dotenv-formatted
 * `.config` file. Importing this module triggers a one-time dotenv load,
 * so it MUST be imported before any module that reads `process.env` at
 * module-eval time.
 */

import dotenv from 'dotenv';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const AF_HOME = join(homedir(), '.agent-freeway');
export const AF_CONFIG_PATH = join(AF_HOME, '.config');
export const AF_LOG_PATH = join(AF_HOME, 'agent-freeway.log');
export const AF_CRASH_LOG_PATH = join(AF_HOME, 'agent-freeway-crash.log');
export const AF_ADAPTER_KEY = 'AF_ADAPTER';
export const AF_STREAMING_KEY = 'AF_STREAMING';
export const AF_STREAMING_RUNTIME_KEYS = {
  claude_code: 'AF_STREAMING_CLAUDE_CODE',
  codex: 'AF_STREAMING_CODEX',
  openclaw: 'AF_STREAMING_OPENCLAW',
};
export const TICLAWK_CONNECTOR_API_KEY = 'TICLAWK_CONNECTOR_API_KEY';
export const LEGACY_TICLAWK_API_KEY = 'TICLAWK_API_KEY';
export const SUPPORTED_ADAPTERS = ['ticlawk', 'telegram'];
// Public CLI keys stay kebab/dotted for usability; the persisted .config file
// stores env-style names because systemd/launchd load it directly.
export const ADAPTER_CONFIG_KEYS = {
  'telegram.bot-token': 'TELEGRAM_BOT_TOKEN',
  'ticlawk.connector-api-key': TICLAWK_CONNECTOR_API_KEY,
  // Backward-compatible CLI alias. This intentionally maps to the connector
  // key instead of the generic publisher-facing TICLAWK_API_KEY name.
  'ticlawk.api-key': TICLAWK_CONNECTOR_API_KEY,
  'ticlawk.api-url': 'TICLAWK_API_URL',
};

export function normalizeAdapterName(value) {
  const normalized = String(value || '').trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (!normalized) return null;
  if (SUPPORTED_ADAPTERS.includes(normalized)) return normalized;
  return null;
}

export function getConfiguredAdapter(config = null) {
  const source = config || loadPersistentConfig();
  return normalizeAdapterName(source[AF_ADAPTER_KEY]) || 'ticlawk';
}

export function normalizeAdapterConfigTarget(target) {
  const normalized = String(target || '').trim().toLowerCase();
  const configKey = ADAPTER_CONFIG_KEYS[normalized];
  if (!configKey) return null;
  return {
    key: normalized,
    configKey,
  };
}

dotenv.config({ path: AF_CONFIG_PATH, quiet: true });

export function loadPersistentConfig() {
  if (!existsSync(AF_CONFIG_PATH)) return {};
  try {
    return dotenv.parse(readFileSync(AF_CONFIG_PATH, 'utf8'));
  } catch {
    return {};
  }
}

export function persistConfig(updates) {
  const current = loadPersistentConfig();
  const next = { ...current, ...updates };
  const lines = [
    '# Persistent agent-freeway config',
    ...Object.entries(next)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key}=${String(value)}`),
  ];

  mkdirSync(dirname(AF_CONFIG_PATH), { recursive: true });
  writeFileSync(AF_CONFIG_PATH, `${lines.join('\n')}\n`, { mode: 0o600 });
  for (const [key, value] of Object.entries(updates || {})) {
    if (value === undefined || value === null || value === '') {
      delete process.env[key];
      continue;
    }
    process.env[key] = String(value);
  }
}

export function migrateLegacyTiclawkConnectorKey() {
  const current = loadPersistentConfig();
  const legacyKey = current[LEGACY_TICLAWK_API_KEY];
  if (!legacyKey) return false;

  const updates = {
    [LEGACY_TICLAWK_API_KEY]: '',
  };
  if (!current[TICLAWK_CONNECTOR_API_KEY]) {
    updates[TICLAWK_CONNECTOR_API_KEY] = legacyKey;
  }

  persistConfig(updates);
  delete process.env[LEGACY_TICLAWK_API_KEY];
  return true;
}

migrateLegacyTiclawkConnectorKey();

function parseBooleanish(value) {
  if (value === undefined || value === null || value === '') return null;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'off', 'no'].includes(normalized)) return false;
  return null;
}

export function normalizeStreamingTarget(target) {
  const normalized = String(target || '').trim().toLowerCase();
  if (normalized === 'streaming') {
    return { key: 'streaming', scope: 'default', configKey: AF_STREAMING_KEY };
  }
  if (normalized.startsWith('streaming.')) {
    const runtimeName = normalized.slice('streaming.'.length);
    if (AF_STREAMING_RUNTIME_KEYS[runtimeName]) {
      return { key: `streaming.${runtimeName}`, scope: runtimeName, configKey: AF_STREAMING_RUNTIME_KEYS[runtimeName] };
    }
  }
  return null;
}

export function getStreamingMode(runtimeName, config = null) {
  const source = config || loadPersistentConfig();
  const defaultMode = parseBooleanish(source[AF_STREAMING_KEY]);
  const runtimeKey = AF_STREAMING_RUNTIME_KEYS[runtimeName];
  const runtimeMode = runtimeKey ? parseBooleanish(source[runtimeKey]) : null;
  if (runtimeMode !== null) return runtimeMode;
  if (defaultMode !== null) return defaultMode;
  return true;
}

export function getStreamingConfigView(config = null) {
  const source = config || loadPersistentConfig();
  const defaultMode = getStreamingMode('__default__', source);
  return {
    streaming: {
      value: defaultMode,
      inherited: false,
    },
    'streaming.claude_code': {
      value: getStreamingMode('claude_code', source),
      inherited: parseBooleanish(source[AF_STREAMING_RUNTIME_KEYS.claude_code]) === null,
    },
    'streaming.codex': {
      value: getStreamingMode('codex', source),
      inherited: parseBooleanish(source[AF_STREAMING_RUNTIME_KEYS.codex]) === null,
    },
  };
}
