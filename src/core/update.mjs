/**
 * Self-update.
 *
 * Re-runs the public install script (overridable via AGENT_FREEWAY_INSTALL_URL),
 * restarts the running systemd unit if any, and prints the new version.
 * Default flow is interactive; `-y` skips the prompt; non-interactive
 * without `-y` exits 1.
 */

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALL_URL = process.env.AGENT_FREEWAY_INSTALL_URL
  || 'https://ticlawk.com/install.sh';

export function readPkgVersion() {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8'));
    return pkg.version || '';
  } catch {
    return '';
  }
}

function promptYesNo(question) {
  if (!process.stdin.isTTY) {
    return Promise.resolve(false);
  }
  process.stdout.write(`${question} `);
  return new Promise((resolveAnswer) => {
    process.stdin.setEncoding('utf8');
    const onData = (chunk) => {
      process.stdin.removeListener('data', onData);
      process.stdin.pause();
      const answer = String(chunk).trim().toLowerCase();
      resolveAnswer(answer === '' || answer === 'y' || answer === 'yes');
    };
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

export async function runSelfUpdate(skipPrompt) {
  const currentVersion = readPkgVersion();
  console.log(`current version: ${currentVersion || '(unknown)'}`);
  console.log(`installer:       ${INSTALL_URL}`);

  if (!skipPrompt) {
    if (!process.stdin.isTTY) {
      console.error('refusing to update non-interactively without -y');
      process.exit(1);
    }
    const ok = await promptYesNo('Run installer to upgrade? [Y/n]');
    if (!ok) {
      console.log('aborted');
      return;
    }
  }

  const installResult = spawnSync('bash', ['-c', `set -euo pipefail; curl -fsSL "${INSTALL_URL}" | bash`], {
    stdio: 'inherit',
  });
  if (installResult.status !== 0) {
    console.error('installer failed');
    process.exit(installResult.status || 1);
  }

  // Best-effort restart of the running daemon, if any.
  if (spawnSync('command', ['-v', 'systemctl'], { shell: true }).status === 0) {
    const isActive = spawnSync('systemctl', ['--user', 'is-active', '--quiet', 'agent-freeway'], { stdio: 'ignore' });
    if (isActive.status === 0) {
      console.log('restarting agent-freeway.service');
      const restart = spawnSync('systemctl', ['--user', 'restart', 'agent-freeway'], { stdio: 'inherit' });
      if (restart.status !== 0) {
        console.error('warning: systemctl restart failed; restart manually');
      }
    }
  }

  // Print the version of whatever is now on PATH.
  const newVer = spawnSync('agent-freeway', ['version'], { encoding: 'utf8' });
  const newVersion = (newVer.stdout || '').trim();
  if (newVersion) {
    console.log(`installed version: ${newVersion}`);
  } else {
    console.log('update complete');
  }
}
