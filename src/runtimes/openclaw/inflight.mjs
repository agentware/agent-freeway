import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AF_HOME } from '../../core/config.mjs';

const IN_FLIGHT_PATH = join(AF_HOME, 'in-flight-openclaw.json');

function readEntries() {
  if (!existsSync(IN_FLIGHT_PATH)) return [];
  try {
    const parsed = JSON.parse(readFileSync(IN_FLIGHT_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeEntries(entries) {
  try {
    mkdirSync(dirname(IN_FLIGHT_PATH), { recursive: true });
    writeFileSync(IN_FLIGHT_PATH, JSON.stringify(entries, null, 2));
  } catch {}
}

export function addInFlight(entry) {
  if (!entry?.messageId || !entry?.bindingId) return;
  const entries = readEntries().filter((current) => current.messageId !== entry.messageId);
  entries.push(entry);
  writeEntries(entries);
}

export function removeInFlight(messageId) {
  if (!messageId) return;
  const entries = readEntries();
  const filtered = entries.filter((entry) => entry.messageId !== messageId);
  if (filtered.length !== entries.length) {
    writeEntries(filtered);
  }
}

export function recoverInFlightEntries() {
  const entries = readEntries();
  if (entries.length > 0) {
    writeEntries([]);
  }
  return entries;
}
