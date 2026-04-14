/**
 * Bus-level structured logging helpers.
 *
 * Pure utility module with no dependencies on other core modules. Used by
 * runtimes, adapters, and the bus itself.
 */

export function isoNow() {
  return new Date().toISOString();
}

export function parseTimeMs(value) {
  if (!value) return null;
  if (typeof value === 'number') return value > 1e12 ? value : null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

export function formatLogMeta(meta = {}) {
  return Object.entries(meta)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
}

export function debugLog(scope, message, meta = {}) {
  const suffix = formatLogMeta(meta);
  console.log(`[${isoNow()}] [${scope}] ${message}${suffix ? ` ${suffix}` : ''}`);
}

export function debugError(scope, message, meta = {}) {
  const suffix = formatLogMeta(meta);
  console.error(`[${isoNow()}] [${scope}] ${message}${suffix ? ` ${suffix}` : ''}`);
}
