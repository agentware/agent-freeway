import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';

const EXT_TO_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
};

function resolveMediaDir(subdir, options = {}) {
  const baseDir = options.baseDir || '/tmp/agent-freeway';
  return `${baseDir}/${subdir}`;
}

async function downloadRemoteMedia(items, subdir, options = {}) {
  const mediaDir = resolveMediaDir(subdir, options);
  mkdirSync(mediaDir, { recursive: true });
  const successful = [];

  for (const item of items) {
    if (item.kind === 'local_path' && item.value && existsSync(item.value)) {
      successful.push({
        path: item.value,
        mime: item.mime || EXT_TO_MIME[extname(item.value).toLowerCase()] || 'application/octet-stream',
        source: item.value,
      });
      continue;
    }
    if (item.kind !== 'remote_url' || !item.value) continue;
    const guessedExt = extname(item.value.split('?')[0] || '').toLowerCase() || '.jpg';
    const localPath = `${mediaDir}/${randomUUID()}${guessedExt}`;
    try {
      const res = await fetch(item.value);
      const buf = Buffer.from(await res.arrayBuffer());
      writeFileSync(localPath, buf);
      successful.push({
        path: localPath,
        mime: item.mime || EXT_TO_MIME[guessedExt] || 'application/octet-stream',
        source: item.value,
      });
    } catch {}
  }

  return successful;
}

export async function buildImageMessageFromInbound(inbound, subdir = 'inbound-media', options = {}) {
  const successful = await downloadRemoteMedia(inbound.media || [], subdir, options);
  const userText = (inbound.text || '').trim();
  if (successful.length === 0) {
    const fallbackList = (inbound.media || [])
      .map((item) => `[media attached: ${item.value}]`)
      .join('\n');
    return [userText, fallbackList].filter(Boolean).join('\n\n').trim() || '(image attached)';
  }

  const lines = successful.map((entry, index) => {
    const prefix = successful.length > 1
      ? `[media attached ${index + 1}/${successful.length}: `
      : '[media attached: ';
    const mimePart = entry.mime ? ` (${entry.mime})` : '';
    const sourcePart = entry.source ? ` | ${entry.source}` : '';
    return `${prefix}${entry.path}${mimePart}${sourcePart}]`;
  });

  return [userText, ...lines].filter(Boolean).join('\n\n').trim();
}

export async function buildCodexInputFromInbound(inbound, subdir = 'codex-media', options = {}) {
  const successful = await downloadRemoteMedia(inbound.media || [], subdir, options);
  if (successful.length === 0) {
    const fallbackList = (inbound.media || []).map((item) => `[media attached: ${item.value}]`).join('\n');
    const text = [(inbound.text || '').trim(), fallbackList].filter(Boolean).join('\n\n').trim() || '(image attached)';
    return [{ type: 'text', text }];
  }

  const input = [];
  if ((inbound.text || '').trim()) {
    input.push({ type: 'text', text: inbound.text.trim() });
  }
  for (const entry of successful) {
    input.push({ type: 'localImage', path: entry.path });
  }
  return input;
}
