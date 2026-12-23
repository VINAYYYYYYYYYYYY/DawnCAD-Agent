// Dawn CAD — Electron main process.
//
// The window is a thin, hardened view of the local Studio backend:
//
//   1. resolve the native `dawn-cad-studio` binary and the built `ui/dist`;
//   2. pick a free loopback port and mint a bearer token plus launch nonce;
//   3. spawn the backend with `--host 127.0.0.1 --port <port>
//      --static-dist <ui/dist>` and both secrets in the environment only;
//   4. wait for `/api/studio/health`, including the launch-nonce echo;
//   5. load `http://127.0.0.1:<port>/` in a sandboxed renderer;
//   6. deny navigation off-origin, popups, `<webview>` and every permission;
//   7. stop the child on quit, and surface startup or crash failures with the
//      scrubbed log tail.
//
// The renderer receives `{ baseUrl, token }` through the narrow preload
// bridge. No token is written to disk, argv, the DOM, a URL or this log.

'use strict';

const { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell } = require('electron');
const path = require('node:path');

const {
  RotatingLog,
  reportStartupFailure,
} = require('./backend-log.cjs');
const {
  HEALTH_PATH,
  READINESS_TIMEOUT_MS,
  REPO_ROOT,
  TRUSTED_HOST,
  BackendProcess,
  buildBackendInvocation,
  mintLaunchNonce,
  mintToken,
  pickFreePort,
  resolveBackendCommand,
} = require('./launcher.cjs');
const {
  attachSecurityPolicy,
  denyPopupsOpeningExternally,
  validateIpcSender,
} = require('./security.cjs');

const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const CHANNEL_CONNECTION = 'dawncad:get-connection';
const CHANNEL_BACKEND_LOG = 'dawncad:get-backend-log';
const APP_ID = 'dev.dawncad.studio';
const DEV_APP_ID = 'dev.dawncad.studio.dev';
const WINDOW_WIDTH = 1280;

function isDevBuild(appLike = app) {
  if (process.env.DAWN_CAD_CHANNEL === 'dev') return true;
  try {
    const name = appLike && typeof appLike.getName === 'function' ? String(appLike.getName() || '') : '';
    return /\(dev\)|-dev$/i.test(name);
  } catch {
    return false;
  }
}

function appDisplayTitle(appLike = app) {
  return isDevBuild(appLike) ? 'Dawn CAD (dev)' : 'Dawn CAD';
}

function resolveAppId(appLike = app) {
  return isDevBuild(appLike) ? DEV_APP_ID : APP_ID;
}
const WINDOW_HEIGHT = 820;
const MIN_WINDOW_WIDTH = 640;
const MIN_WINDOW_HEIGHT = 480;
const LOG_READ_BYTES = 256 * 1024;

let backendProcess = null;
let mainWindow = null;
let logger = null;
let shuttingDown = false;

/** Where Electron keeps this application's logs. */
function resolveLogsDirectory(appLike = app) {
  try {
    const logs = appLike && typeof appLike.getPath === 'function' ? appLike.getPath('logs') : null;
    if (logs) return path.resolve(logs);
  } catch {
    // fall through to the user data directory
  }
  try {
    const userData = appLike && typeof appLike.getPath === 'function' ? appLike.getPath('userData') : null;
    if (userData) return path.join(path.resolve(userData), 'logs');
  } catch {
    // fall through to the repository-local development directory
  }
  return path.join(REPO_ROOT, 'ui', 'shell', 'logs');
}

function createBackendLogger({ token, nonce, directory } = {}) {
  return new RotatingLog({
    dir: directory || resolveLogsDirectory(),
    secrets: [token, nonce].filter(Boolean),
  });
}

function logLine(text) {
  if (logger && typeof logger.write === 'function') {
    try {
      logger.write(text.endsWith('\n') ? text : `${text}\n`);
    } catch {
      // logging must never take the app down
    }
  }
}

function installPermissionPolicy() {
  for (const current of [session.defaultSession]) {
    current.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    current.setPermissionCheckHandler(() => false);
    if (typeof current.setDevicePermissionHandler === 'function') {
      current.setDevicePermissionHandler(() => false);
    }
    if (typeof current.setDisplayMediaRequestHandler === 'function') {
      current.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    }
  }
}

/** Open an allowlisted provider key page in the operator's own browser. */
function openExternalLink(url) {
  return shell.openExternal(url, { activate: true });
}

function installGlobalWebContentsPolicy() {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(denyPopupsOpeningExternally(openExternalLink));
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

function registerIpc(win, baseUrl, token) {
  ipcMain.removeHandler(CHANNEL_CONNECTION);
  ipcMain.removeHandler(CHANNEL_BACKEND_LOG);
  ipcMain.handle(CHANNEL_CONNECTION, (event) => {
    validateIpcSender(event, win, baseUrl);
    return { baseUrl, token };
  });
  ipcMain.handle(CHANNEL_BACKEND_LOG, (event) => {
    validateIpcSender(event, win, baseUrl);
    if (!logger) return { text: '', bytes: 0, truncated: false, maxBytes: LOG_READ_BYTES };
    return logger.readTail(LOG_READ_BYTES);
  });
}

function stopBackend() {
  if (shuttingDown) return;
  shuttingDown = true;
  ipcMain.removeHandler(CHANNEL_CONNECTION);
  ipcMain.removeHandler(CHANNEL_BACKEND_LOG);
  if (backendProcess) backendProcess.shutdown();
}

function startupFailure(reason, title = 'Dawn CAD could not start') {
  reportStartupFailure({ dialog, logger, title, reason });
}

function createWindow(origin, token) {
  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    frame: true,
    show: false,
    title: appDisplayTitle(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#FAF7F1',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      spellcheck: false,
      webviewTag: false,
      safeDialogs: true,
    },
  });

  registerIpc(win, origin, token);
  attachSecurityPolicy(win, origin, openExternalLink);

  win.once('ready-to-show', () => {
    win.show();
  });
  win.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) {
      logLine(
        `[shell] the UI failed to load (${code} ${description}) at ${url}; ` +
        'the backend is still running, so a reload may recover.',
      );
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    logLine(`[shell] the renderer exited (${details && details.reason ? details.reason : 'unknown'})`);
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    stopBackend();
  });

  win.loadURL(`${origin}/`);
  return win;
}

async function main() {
  const port = await pickFreePort();
  const token = mintToken();
  const nonce = mintLaunchNonce();
  logger = createBackendLogger({ token, nonce });

  const resolved = resolveBackendCommand({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    repoRoot: REPO_ROOT,
    platform: process.platform,
  });

  logLine(
    `[shell] Dawn CAD ${app.getVersion()} starting ` +
    `(${app.isPackaged ? 'packaged' : 'development'}, mode=${resolved.mode})`,
  );
  logLine(`[shell] backend=${resolved.command}`);
  logLine(`[shell] static=${resolved.staticDist}`);
  logLine(`[shell] port=${port}; health=${HEALTH_PATH}`);

  if (!resolved.exists) {
    logLine(`[shell] startup refused: ${resolved.instructions}`);
    startupFailure(resolved.instructions);
    app.exit(1);
    return;
  }

  const backendEnv = { ...resolved.env };
  if (isDevBuild() && !String(backendEnv.DAWN_CAD_STUDIO_DATA_DIR || '').trim()) {
    try {
      const userData = typeof app.getPath === 'function' ? app.getPath('userData') : null;
      if (userData) {
        backendEnv.DAWN_CAD_STUDIO_DATA_DIR = path.join(path.resolve(userData), 'studio-data');
      }
    } catch {
      // keep default data dir when userData is unavailable
    }
  }

  const invocation = buildBackendInvocation({
    command: resolved.command,
    args: resolved.args,
    cwd: resolved.cwd,
    env: backendEnv,
    port,
    token,
    nonce,
    staticDist: resolved.staticDist,
  });

  backendProcess = new BackendProcess({
    ...invocation,
    requireLaunchNonce: true,
    logger,
  });
  backendProcess.start();

  try {
    await backendProcess.waitForHealth(READINESS_TIMEOUT_MS);
    logLine('[shell] the backend reported healthy with the launch nonce.');
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    backendProcess.shutdown();
    logLine(`[shell] the backend did not become ready: ${detail}`);
    startupFailure(
      'The Dawn CAD backend did not become ready, so the workspace could not open.\n\n' +
      detail,
    );
    app.exit(1);
    return;
  }

  const origin = `http://${TRUSTED_HOST}:${port}`;

  backendProcess.onUnexpectedExit = ({ code, signal }) => {
    logLine(
      `[shell] the backend exited unexpectedly after startup ` +
      `(code=${code ?? 'null'} signal=${signal ?? 'null'}); closing.`,
    );
    stopBackend();
    startupFailure(
      'The Dawn CAD backend process exited unexpectedly, so the workspace can no ' +
      'longer work. The application will now close.',
      'Dawn CAD backend stopped',
    );
    app.quit();
  };

  mainWindow = createWindow(origin, token);
  return mainWindow;
}

function bootstrap() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return Promise.resolve(null);
  }
  app.setAppUserModelId(resolveAppId());
  app.enableSandbox();
  installGlobalWebContentsPolicy();

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('window-all-closed', () => {
    stopBackend();
    app.quit();
  });
  app.on('before-quit', stopBackend);
  const handleSignal = () => {
    stopBackend();
    app.quit();
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  return app.whenReady().then(() => {
    installPermissionPolicy();
    return main().catch((cause) => {
      stopBackend();
      const detail = cause instanceof Error ? cause.message : String(cause);
      logLine(`[shell] unexpected startup failure: ${detail}`);
      startupFailure(
        'Dawn CAD could not finish starting.\n\n' + detail,
      );
      app.exit(1);
      return null;
    });
  });
}

module.exports = {
  APP_ID,
  CHANNEL_BACKEND_LOG,
  CHANNEL_CONNECTION,
  LOG_READ_BYTES,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  PRELOAD_PATH,
  WINDOW_HEIGHT,
  WINDOW_WIDTH,
  bootstrap,
  createBackendLogger,
  createWindow,
  installPermissionPolicy,
  main,
  resolveLogsDirectory,
};
