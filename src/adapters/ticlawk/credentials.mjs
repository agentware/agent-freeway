/**
 * ticlawk adapter — API key persistence.
 *
 * The ticlawk connect flow returns a `tk_...` bearer key in response to
 * a local adapter connect call. We persist it to `~/.agent-freeway/.config` and export
 * it via `process.env.TICLAWK_API_KEY` so subsequent `api.*` calls
 * pick it up without any runtime plumbing.
 */

import { persistConfig, AF_CONFIG_PATH } from '../../core/config.mjs';

export function persistApiCredential(apiKey) {
  if (!apiKey || !apiKey.startsWith('tk_')) return;

  persistConfig({ TICLAWK_API_KEY: apiKey, TICLAWK_SETUP_CODE: '' });
  process.env.TICLAWK_API_KEY = apiKey;
  delete process.env.TICLAWK_SETUP_CODE;
  console.log(`[connect] saved TICLAWK_API_KEY to ${AF_CONFIG_PATH}`);
}
