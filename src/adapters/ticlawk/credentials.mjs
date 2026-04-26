/**
 * ticlawk adapter — API key persistence.
 *
 * The ticlawk connect flow returns a `tk_...` bearer key in response to
 * a local adapter connect call. We persist it to `~/.agent-freeway/.config`
 * using the connector-specific env name so publisher scripts can keep using
 * `TICLAWK_API_KEY` without being polluted by agent-freeway.
 */

import { AF_CONFIG_PATH, LEGACY_TICLAWK_API_KEY, persistConfig, TICLAWK_CONNECTOR_API_KEY } from '../../core/config.mjs';

export function persistApiCredential(apiKey) {
  if (!apiKey || !apiKey.startsWith('tk_')) return;

  persistConfig({
    [TICLAWK_CONNECTOR_API_KEY]: apiKey,
    [LEGACY_TICLAWK_API_KEY]: '',
    TICLAWK_SETUP_CODE: '',
  });
  process.env[TICLAWK_CONNECTOR_API_KEY] = apiKey;
  delete process.env[LEGACY_TICLAWK_API_KEY];
  delete process.env.TICLAWK_SETUP_CODE;
  console.log(`[connect] saved ${TICLAWK_CONNECTOR_API_KEY} to ${AF_CONFIG_PATH}`);
}
