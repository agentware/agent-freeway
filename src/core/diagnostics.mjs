/**
 * Process-level crash diagnostics.
 *
 * Installs listeners for unhandledRejection / uncaughtException / SIGINT /
 * SIGTERM / exit and appends a structured payload to
 * ~/.agent-freeway/agent-freeway-crash.log so a dead daemon leaves a forensic trail.
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { AF_HOME, AF_CRASH_LOG_PATH } from './config.mjs';

let diagnosticsInstalled = false;

function formatDiagnosticValue(value) {
  if (value instanceof Error) {
    return value.stack || `${value.name}: ${value.message}`;
  }
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function writeExitDiagnostic(kind, value) {
  const lines = [
    `[${new Date().toISOString()}] ${kind}`,
    `pid=${process.pid}`,
  ];

  if (value !== undefined) {
    lines.push(formatDiagnosticValue(value));
  }

  const payload = `${lines.join('\n')}\n\n`;

  try {
    mkdirSync(AF_HOME, { recursive: true });
    appendFileSync(AF_CRASH_LOG_PATH, payload, 'utf8');
  } catch {
    // Best-effort logging only.
  }

  try {
    process.stderr.write(payload);
  } catch {
    // Ignore stderr failures during shutdown.
  }
}

export function installProcessDiagnostics() {
  if (diagnosticsInstalled) return;
  diagnosticsInstalled = true;

  process.on('unhandledRejection', (reason) => {
    writeExitDiagnostic('unhandledRejection', reason);
    process.exit(1);
  });

  process.on('uncaughtException', (err) => {
    writeExitDiagnostic('uncaughtException', err);
    process.exit(1);
  });

  process.on('SIGINT', () => {
    writeExitDiagnostic('signal SIGINT');
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    writeExitDiagnostic('signal SIGTERM');
    process.exit(0);
  });

  process.on('exit', (code) => {
    writeExitDiagnostic(`exit diagnostic code=${code}`);
  });
}
