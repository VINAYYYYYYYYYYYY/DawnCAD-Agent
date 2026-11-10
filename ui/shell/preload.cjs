// Dawn CAD — preload bridge.
//
// Loaded with `contextIsolation: true` and `sandbox: true`. Exposes exactly
// two read-only calls:
//
//   window.dawncad.getConnection()  -> { baseUrl, token } | null
//   window.dawncad.getBackendLog()  -> { text, bytes, truncated, maxBytes }
//
// The bearer token stays in the main process and is handed to the renderer
// only through this bridge, per request, in memory. No generic IPC, no Node
// API, no filesystem path and no write operation reach the renderer.
//
// This file is loaded by Electron's sandboxed preload loader, so it uses only
// `require('electron')` plus globals. Validation is duplicated in
// `security.cjs` on the main-process side; this copy makes a compromised
// renderer receive a malformed value only as an exception, never as a usable
// secret.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL_CONNECTION = 'dawncad:get-connection';
const CHANNEL_BACKEND_LOG = 'dawncad:get-backend-log';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);
const MIN_TOKEN_LENGTH = 16;
const MAX_TOKEN_LENGTH = 128;
const MAX_LOG_BYTES = 1024 * 1024;

function loopbackOrigin(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!LOOPBACK_HOSTS.has(url.hostname)) return null;
  if (url.username || url.password) return null;
  return url.origin;
}

function validateConnection(value) {
  if (typeof value !== 'object' || value === null) {
    throw new Error('the desktop shell returned no connection');
  }
  const baseUrl = loopbackOrigin(value.baseUrl);
  if (baseUrl === null) {
    throw new Error('the desktop shell returned a non-loopback connection');
  }
  if (typeof value.token !== 'string') {
    throw new Error('the desktop shell returned no token');
  }
  const token = value.token.trim();
  if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
    throw new Error('the desktop shell returned an invalid token');
  }
  return Object.freeze({ baseUrl, token });
}

function validateBackendLog(value) {
  if (typeof value !== 'object' || value === null) {
    throw new Error('the desktop shell returned no backend log');
  }
  const text = typeof value.text === 'string' ? value.text : null;
  if (text === null) {
    throw new Error('the desktop shell returned a malformed backend log');
  }
  const bytes = Number(value.bytes);
  const maxBytes = Number(value.maxBytes);
  if (!Number.isFinite(bytes) || bytes < 0 || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error('the desktop shell returned a malformed backend log');
  }
  if (new TextEncoder().encode(text).byteLength > MAX_LOG_BYTES) {
    throw new Error('the desktop shell returned an oversized backend log');
  }
  return Object.freeze({
    text,
    bytes,
    truncated: value.truncated === true,
    maxBytes,
  });
}

const bridge = Object.freeze({
  async getConnection() {
    const value = await ipcRenderer.invoke(CHANNEL_CONNECTION);
    if (value === null || value === undefined) return null;
    return validateConnection(value);
  },
  async getBackendLog() {
    return validateBackendLog(await ipcRenderer.invoke(CHANNEL_BACKEND_LOG));
  },
});

contextBridge.exposeInMainWorld('dawncad', bridge);
