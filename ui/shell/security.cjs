// Dawn CAD — renderer security policy shared by the Electron main process.
//
// This module is Electron-free: the tests exercise the same URLs and fake
// sender objects the real handlers see. The shell is a thin window around a
// trusted loopback origin; every navigation, popup, webview and IPC message
// must prove it belongs to that origin and that main frame.

'use strict';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/**
 * Hosts whose "Get a key" pages the shell may open in the system browser.
 * These are the providers' own key consoles (the backend registry's
 * `key_url`s). Any other popup stays denied; nothing ever opens inside the app.
 */
const EXTERNAL_LINK_HOSTS = new Set([
  'aistudio.google.com',
  'api.together.ai',
  'bailian.console.alibabacloud.com',
  'cloud.cerebras.ai',
  'console.anthropic.com',
  'console.aws.amazon.com',
  'console.groq.com',
  'console.mistral.ai',
  'console.x.ai',
  'fireworks.ai',
  'opencode.ai',
  'openrouter.ai',
  'platform.deepseek.com',
  'platform.minimax.io',
  'platform.moonshot.ai',
  'platform.openai.com',
  'portal.azure.com',
  'vercel.com',
  'z.ai',
]);

/**
 * Return the URL to hand to the system browser, or null.
 *
 * Only plain `https:` URLs on an allowlisted host qualify. Credentials,
 * other schemes and look-alike hosts (`opencode.ai.evil.example`) are refused.
 */
function externalLinkUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!EXTERNAL_LINK_HOSTS.has(url.hostname)) return null;
  return url.href;
}

/** A window-open handler: allowlisted links go to the system browser; every popup is denied. */
function denyPopupsOpeningExternally(openExternal) {
  return (details) => {
    const target = externalLinkUrl(details && details.url);
    if (target && typeof openExternal === 'function') {
      Promise.resolve()
        .then(() => openExternal(target))
        .catch(() => {});
    }
    return { action: 'deny' };
  };
}
const MIN_TOKEN_LENGTH = 16;
const MAX_TOKEN_LENGTH = 128;

function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTS.has(hostname);
}

/**
 * Return the normalised origin of an http(s) loopback URL, or null.
 *
 * `URL#origin` is used instead of a string prefix: `startsWith` accepted
 * `http://127.0.0.1:PORT@attacker.example/` and
 * `http://127.0.0.1:PORT.attacker.example/`, both of which a user agent
 * resolves to a different origin than the Studio backend.
 */
function loopbackOrigin(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!isLoopbackHostname(url.hostname)) return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/** Whether `target` is exactly the trusted origin (any path under it). */
function isTrustedOriginUrl(target, trustedOrigin) {
  if (typeof trustedOrigin !== 'string') return false;
  const origin = loopbackOrigin(target);
  return origin !== null && origin === trustedOrigin;
}

/**
 * Validate a connection object before it crosses the bridge.
 *
 * The renderer repeats this validation; the main process keeps the same rule
 * so a bug in the renderer cannot turn the bridge into a general-purpose
 * secret reader. The token is returned unchanged and never logged.
 */
function validateConnectionValue(value) {
  if (typeof value !== 'object' || value === null) {
    throw new Error('the connection is malformed');
  }
  const record = value;
  if (typeof record.baseUrl !== 'string' || typeof record.token !== 'string') {
    throw new Error('the connection is malformed');
  }
  const origin = loopbackOrigin(record.baseUrl);
  if (origin === null) {
    throw new Error('the connection base URL must be a loopback http(s) origin');
  }
  const token = record.token.trim();
  if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH) {
    throw new Error(
      `the connection token must be between ${MIN_TOKEN_LENGTH} and ${MAX_TOKEN_LENGTH} characters`,
    );
  }
  if (/\s/.test(token)) {
    throw new Error('the connection token must not contain whitespace');
  }
  return { baseUrl: origin, token };
}

/**
 * Validate the IPC sender.
 *
 * Every request must come from the exact `BrowserWindow`'s main frame, and
 * that frame's URL must be the trusted origin. A child frame, a devtools
 * context or another window cannot use the bridge.
 */
function validateIpcSender(event, win, trustedOrigin) {
  if (!event || !win) throw new Error('ipc sender unavailable');
  const sender = event.sender;
  const frame = event.senderFrame;
  if (!sender || (typeof sender.isDestroyed === 'function' && sender.isDestroyed())) {
    throw new Error('ipc sender unavailable');
  }
  if (!win.webContents || sender !== win.webContents) {
    throw new Error('ipc sender is not the trusted window');
  }
  if (!frame || (win.webContents.mainFrame && frame !== win.webContents.mainFrame)) {
    throw new Error('ipc sender frame is not the main frame');
  }
  if (!frame.url) {
    throw new Error('ipc sender frame url is unavailable');
  }
  if (!isTrustedOriginUrl(frame.url, trustedOrigin)) {
    let origin = 'unparseable';
    try {
      origin = new URL(frame.url).origin;
    } catch {
      // keep the label
    }
    throw new Error(`ipc sender origin mismatch (got ${origin})`);
  }
  return true;
}

/** A navigation is allowed only when it stays on the trusted origin. */
function shouldAllowNavigation(target, trustedOrigin) {
  return isTrustedOriginUrl(target, trustedOrigin);
}

/**
 * Attach the window's navigation, popup and webview policy.
 *
 * The initial `loadURL` is programmatic and does not pass through
 * `will-navigate`; every later navigation, including a server redirect, does.
 * Permissions are denied on the session in `main.cjs` because Electron only
 * offers those handlers there.
 */
function attachSecurityPolicy(win, trustedOrigin, openExternal) {
  const refuseUntrustedNavigation = (event, target) => {
    if (!shouldAllowNavigation(target, trustedOrigin)) {
      event.preventDefault();
    }
  };
  const webContents = win.webContents;
  webContents.on('will-navigate', refuseUntrustedNavigation);
  webContents.on('will-redirect', refuseUntrustedNavigation);
  if (typeof webContents.on === 'function') {
    webContents.on('will-frame-navigate', (event, details) => {
      const target = details && details.url;
      if (target && !shouldAllowNavigation(target, trustedOrigin)) event.preventDefault();
    });
  }
  webContents.on('will-attach-webview', (event) => event.preventDefault());
  webContents.setWindowOpenHandler(denyPopupsOpeningExternally(openExternal));
  return {
    trustedOrigin,
    dispose() {
      webContents.removeListener('will-navigate', refuseUntrustedNavigation);
      webContents.removeListener('will-redirect', refuseUntrustedNavigation);
    },
  };
}

module.exports = {
  EXTERNAL_LINK_HOSTS,
  LOOPBACK_HOSTS,
  MAX_TOKEN_LENGTH,
  MIN_TOKEN_LENGTH,
  attachSecurityPolicy,
  denyPopupsOpeningExternally,
  externalLinkUrl,
  isLoopbackHostname,
  isTrustedOriginUrl,
  loopbackOrigin,
  shouldAllowNavigation,
  validateConnectionValue,
  validateIpcSender,
};
