/**
 * OpenClaw Gateway connection config and device identity.
 *
 * Reads the user's local OpenClaw install (`~/.openclaw/openclaw.json`,
 * `~/.openclaw/identity/device.json`) to recover the gateway token,
 * deviceId, and the keypair used to sign the connect challenge.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

export const GATEWAY_HOST = process.env.GATEWAY_HOST || '127.0.0.1';
export const GATEWAY_PORT = process.env.GATEWAY_PORT || 18789;

export function loadOpenClawConfig() {
  try {
    const configPath = `${homedir()}/.openclaw/openclaw.json`;
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const identityPath = `${homedir()}/.openclaw/identity/device.json`;
    const identity = JSON.parse(readFileSync(identityPath, 'utf8'));
    return {
      gatewayToken: config.gateway?.auth?.token || '',
      deviceId: identity.deviceId,
      publicKey: (() => {
        const spki = identity.publicKeyPem?.match(/-----BEGIN PUBLIC KEY-----\n(.*?)\n-----END/s)?.[1]?.replace(/\n/g, '') || '';
        const der = Buffer.from(spki, 'base64');
        return der.length === 44 ? der.subarray(12).toString('base64url') : spki;
      })(),
      privateKeyPem: identity.privateKeyPem,
    };
  } catch {
    return { gatewayToken: process.env.GATEWAY_TOKEN || '', deviceId: '', publicKey: '', privateKeyPem: '' };
  }
}
