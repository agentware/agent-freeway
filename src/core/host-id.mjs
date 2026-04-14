import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { AF_HOME } from './config.mjs';

const HOST_ID_PATH = join(AF_HOME, 'host-id');

let cachedHostId = null;

export function getHostId() {
  if (cachedHostId) return cachedHostId;

  try {
    if (existsSync(HOST_ID_PATH)) {
      const current = readFileSync(HOST_ID_PATH, 'utf8').trim();
      if (current) {
        cachedHostId = current;
        return cachedHostId;
      }
    }
  } catch {}

  const next = `${hostname()}:${randomUUID()}`;
  try {
    mkdirSync(dirname(HOST_ID_PATH), { recursive: true });
    writeFileSync(HOST_ID_PATH, `${next}\n`, { mode: 0o600 });
  } catch {}
  cachedHostId = next;
  return cachedHostId;
}
