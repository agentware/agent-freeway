import { extname } from 'node:path';
import { homedir } from 'node:os';

export const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};

export function extractMediaPaths(text) {
  const extPattern = Object.keys(MIME_MAP).map((entry) => entry.replace('.', '\\.')).join('|');
  const re = new RegExp(`([~/][\\w.\\-~/]+(?:${extPattern}))`, 'gi');
  const paths = new Set();
  for (const match of String(text || '').matchAll(re)) {
    const candidate = match[1].startsWith('~') ? match[1].replace(/^~/, homedir()) : match[1];
    paths.add(candidate);
  }
  return [...paths];
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stripMediaPathReferences(text, explicitPaths = []) {
  let next = String(text || '');
  const paths = [...new Set([
    ...explicitPaths,
    ...extractMediaPaths(next),
  ])];

  for (const path of paths) {
    const escapedPath = escapeRegExp(path);
    next = next
      .replace(new RegExp(`<img[^>]+src=["'](?:about:)?${escapedPath}["'][^>]*>`, 'gi'), '')
      .replace(new RegExp(`!\\[[^\\]]*\\]\\(\\s*<?${escapedPath}>?(?:\\s+["'][^"']*["'])?\\s*\\)`, 'gi'), '')
      .replace(new RegExp(`!\\[[^\\]]*\\]\\(\\s*<?about:(?:\\/){0,3}${escapedPath}>?(?:\\s+["'][^"']*["'])?\\s*\\)`, 'gi'), '')
      .replace(new RegExp(`\\[media attached[^\\]]*${escapedPath}[^\\]]*\\]\\s*`, 'gi'), '')
      .replace(new RegExp(`^\\s*${escapedPath}\\s*$`, 'gim'), '')
      .replace(new RegExp(escapedPath, 'g'), '');
  }

  return next
    .replace(/<img[^>]+src=["']about:(?:\/){0,3}(?:tmp|private|var|Users|home)[^"']*["'][^>]*>/gi, '')
    .replace(/!\[[^\]]*\]\(\s*<?about:(?:\/){0,3}(?:tmp|private|var|Users|home)[^)]*\)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeOutboundMedia(result) {
  const explicit = Array.isArray(result?.mediaUrls) ? result.mediaUrls : [];
  const inferred = extractMediaPaths(result?.text || '');
  return [...new Set([...explicit, ...inferred])].map((path) => ({
    kind: 'local_path',
    value: path,
    mime: MIME_MAP[extname(path).toLowerCase()] || 'application/octet-stream',
  }));
}
