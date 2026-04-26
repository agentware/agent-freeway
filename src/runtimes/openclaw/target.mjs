/**
 * OpenClaw target helpers.
 *
 * Public and persisted state only carries `agentId`. The gateway-specific
 * `agent:<id>:main` session key is derived internally when dispatching.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

let cachedOpenClawConfig = null;

function loadOpenClawConfig() {
  if (cachedOpenClawConfig !== null) return cachedOpenClawConfig;
  const home = process.env.HOME || '';
  const configPath = home ? join(home, '.openclaw', 'openclaw.json') : '';
  if (!configPath || !existsSync(configPath)) {
    cachedOpenClawConfig = {};
    return cachedOpenClawConfig;
  }
  try {
    cachedOpenClawConfig = JSON.parse(readFileSync(configPath, 'utf8')) || {};
  } catch {
    cachedOpenClawConfig = {};
  }
  return cachedOpenClawConfig;
}

export function normalizeOpenClawAgentId(value) {
  const trimmed = String(value || '').trim().toLowerCase();
  if (!trimmed) return 'main';
  return trimmed.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'main';
}

export function resolveOpenClawWorkspace(agentId) {
  const normalizedId = normalizeOpenClawAgentId(agentId);
  const config = loadOpenClawConfig();
  const agents = Array.isArray(config?.agents?.list) ? config.agents.list : [];
  const matched = agents.find((agent) => normalizeOpenClawAgentId(agent?.id || agent?.name || '') === normalizedId);
  const workspace = String(matched?.workspace || '').trim();
  return workspace || '';
}

export function buildOpenClawSessionKey(agentId = 'main') {
  return `agent:${normalizeOpenClawAgentId(agentId)}:main`;
}

export function describeGatewayRequestContext(req = {}) {
  const agentId = normalizeOpenClawAgentId(req.agentId || 'main');
  const parts = [
    `channelId=${req.channelId || 'unknown'}`,
    `agentId=${agentId}`,
    `sessionKey=${req.sessionKey || buildOpenClawSessionKey(agentId)}`,
  ];
  if (req.runId) parts.push(`runId=${req.runId}`);
  return parts.join(' ');
}
