import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readmePath = path.join(rootDir, 'README.md');
const usageStart = '<!-- usage:start -->';
const usageEnd = '<!-- usage:end -->';

async function main() {
  const { stdout } = await execFileAsync('node', [path.join(rootDir, 'bin', 'agent-freeway.mjs'), '--help'], {
    cwd: rootDir,
  });
  const usageBlock = `${usageStart}\n\`\`\`text\n${stdout.trimEnd()}\n\`\`\`\n${usageEnd}`;

  const readme = await readFile(readmePath, 'utf8');
  if (!readme.includes(usageStart) || !readme.includes(usageEnd)) {
    throw new Error('README.md is missing usage markers');
  }

  const nextReadme = readme.replace(
    new RegExp(`${usageStart}[\\s\\S]*?${usageEnd}`),
    usageBlock
  );

  await writeFile(readmePath, nextReadme, 'utf8');
  console.log('wrote README.md usage block');
}

main().catch((err) => {
  console.error(err.message || String(err));
  process.exit(1);
});
