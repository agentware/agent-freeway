/**
 * ticlawk adapter — final agent message / media write path.
 *
 * Everything here turns an agent result (text + optional media local paths)
 * into a terminal runtime result written back to ticlawk.
 *
 * This module imports from `./api.mjs` (HTTP client) and from
 * `../../core/logger.mjs` (structured logging). No runtime dependencies.
 */

import { existsSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as api from './api.mjs';
import { extractMediaPaths } from '../../core/media/outbound.mjs';
import { debugLog, debugError } from '../../core/logger.mjs';
import { TICLAWK_CONNECTOR_API_KEY } from '../../core/config.mjs';

const MIME_MAP = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.opus': 'audio/opus', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

async function uploadFile(localPath) {
  if (!process.env[TICLAWK_CONNECTOR_API_KEY]) {
    console.log('[relay] no API key configured, skipping upload:', localPath);
    return null;
  }
  if (!existsSync(localPath)) {
    console.log('[relay] file not found:', localPath);
    return null;
  }

  const ext = extname(localPath).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';
  const fileName = `${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
  const filePath = `cards/${fileName}`;
  const fileData = readFileSync(localPath);

  try {
    const url = await api.uploadFile(filePath, fileData, contentType);
    console.log('[relay] uploaded:', fileName);
    return url;
  } catch (err) {
    console.error('[relay] upload failed:', err.message);
    return null;
  }
}

export async function uploadMediaUrls(localPaths) {
  const urls = [];
  for (const p of localPaths) {
    const url = await uploadFile(p);
    if (url) urls.push(url);
  }
  return urls;
}

export async function processAndSaveResult(result, opts) {
  const { sessionKey, type, replyToMessageId, agent, sessionId, turnId, runtimeVersion } = opts;
  const startedAt = Date.now();

  // Collect media: from agent mediaUrls + parsed from text
  const allLocalPaths = [...new Set([
    ...(result.mediaUrls || []),
    ...extractMediaPaths(result.text || ''),
  ])];

  debugLog('relay', 'process-result.begin', {
    channelId: sessionKey,
    type,
    parentMessageId: replyToMessageId || null,
    textLength: result.text?.length || 0,
    localMediaCount: allLocalPaths.length,
  });

  // Upload to ticlawk storage
  const uploadedUrls = await uploadMediaUrls(allLocalPaths);

  const updateId = randomUUID();
  debugLog('relay', 'post-final.begin', {
    channelId: sessionKey,
    updateId,
    durationMs: Date.now() - startedAt,
    uploadedMediaCount: uploadedUrls.length,
  });
  try {
    await api.postRuntimeResult({
      agent,
      channel_id: sessionKey,
      session_id: sessionId || null,
      cwd: '',
      runtime_version: runtimeVersion ?? null,
      result_id: updateId,
      turn_id: turnId || replyToMessageId || null,
      reply_to_message_id: replyToMessageId || null,
      origin_ts: new Date().toISOString(),
      text: result.text || '',
      media_urls: uploadedUrls,
      output_type: type || 'agent_message',
    });
  } catch (err) {
    debugError('relay', 'post-final.failed', {
      channelId: sessionKey,
      updateId,
      durationMs: Date.now() - startedAt,
      error: err.message,
    });
    throw err;
  }
  debugLog('relay', 'process-result.ok', {
    channelId: sessionKey,
    updateId,
    durationMs: Date.now() - startedAt,
    uploadedMediaCount: uploadedUrls.length,
  });
  return { id: updateId, channelId: sessionKey };
}
