// Tests for the Electron shell's pure main-process logic.
//
// Run with: `node --test shell/test/*.test.cjs` from `ui/`.
// Electron itself is not imported; the preload is executed in a `vm` with a
// fake `electron` module, and the backend is a real loopback HTTP server with
// an injected `fetch`. No root `npm install`, network, credentials or real
// backend process is used.

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_FILES,
  RotatingLog,
  formatStartupFailure,
  reportStartupFailure,
  scrubSecrets,
} = require('../backend-log.cjs');
const {
  HEALTH_PATH,
  LAUNCH_NONCE_HEADER,
  BackendProcess,
  augmentDesktopPath,
  buildBackendInvocation,
  desktopPathDirectories,
  developmentBackendOverride,
  mintLaunchNonce,
  mintToken,
  pickFreePort,
  resolveBackendCommand,
} = require('../launcher.cjs');
const {
  attachSecurityPolicy,
  isTrustedOriginUrl,
  loopbackOrigin,
  validateConnectionValue,
  validateIpcSender,
} = require('../security.cjs');

const SHELL_ROOT = path.resolve(__dirname, '..');
const UI_ROOT = path.resolve(SHELL_ROOT, '..');
const PRELOAD_PATH = path.join(SHELL_ROOT, 'preload.cjs');
const TOKEN = 'unit-test-token-0123456789abcdef';
const NONCE = 'unit-test-nonce-0123456789abcdef';

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dawn-cad-shell-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function makeExecutable(filePath, contents = 'native-backend') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
  if (process.platform !== 'win32') fs.chmodSync(filePath, 0o755);
}

function writeFile(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

test('mintToken returns a 24-byte base64url bearer token', () => {
  const seen = new Set();
  for (let index = 0; index < 64; index += 1) {
    const token = mintToken();
    assert.match(token, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(Buffer.from(token, 'base64url').length, 24);
    assert.ok(!seen.has(token), 'tokens must not repeat');
    seen.add(token);
  }
  assert.match(mintLaunchNonce(), /^[A-Za-z0-9_-]{32}$/);
});

test('buildBackendInvocation keeps secrets out of argv and appends the CLI flags', () => {
  const invocation = buildBackendInvocation({
    command: '/opt/dawncad/dawn-cad-studio',
    args: ['--data-dir', '/tmp/dawncad data'],
    cwd: '/opt/dawncad',
    env: { PATH: '/usr/bin', DAWN_CAD_STUDIO_TOKEN: 'stale-token-stale-token' },
    port: 43123,
    token: TOKEN,
    nonce: NONCE,
    staticDist: '/opt/dawncad/ui/dist',
  });
  assert.equal(invocation.command, '/opt/dawncad/dawn-cad-studio');
  assert.deepEqual(invocation.args, [
    '--data-dir', '/tmp/dawncad data',
    '--host', '127.0.0.1',
    '--port', '43123',
    '--static-dist', '/opt/dawncad/ui/dist',
  ]);
  assert.ok(!invocation.args.join(' ').includes(TOKEN));
  assert.ok(!invocation.args.join(' ').includes(NONCE));
  assert.equal(invocation.env.DAWN_CAD_STUDIO_TOKEN, TOKEN);
  assert.equal(invocation.env.DAWN_CAD_STUDIO_LAUNCH_NONCE, NONCE);
  assert.equal(invocation.env.PATH, '/usr/bin');
});

test('buildBackendInvocation drops a stale launch nonce when this launch has none', () => {
  const invocation = buildBackendInvocation({
    command: '/opt/dawncad/dawn-cad-studio',
    port: 4321,
    token: TOKEN,
    env: { DAWN_CAD_STUDIO_LAUNCH_NONCE: 'stale-nonce-stale-nonce' },
  });
  assert.equal(invocation.env.DAWN_CAD_STUDIO_LAUNCH_NONCE, undefined);
});

test('buildBackendInvocation rejects a missing command, bad port and short token', () => {
  assert.throws(() => buildBackendInvocation({ port: 4321, token: TOKEN }), /command/);
  assert.throws(
    () => buildBackendInvocation({ command: 'x', port: 0, token: TOKEN }),
    /port/,
  );
  assert.throws(
    () => buildBackendInvocation({ command: 'x', port: 4321, token: 'short' }),
    /token/,
  );
});

test('resolveBackendCommand resolves the packaged bundle and strips dev overrides', (t) => {
  const root = temporaryDirectory(t);
  const resources = path.join(root, 'resources');
  const backendDir = path.join(resources, 'backend');
  makeExecutable(path.join(backendDir, 'dawn-cad-studio'));
  writeFile(path.join(backendDir, 'ui', 'dist', 'index.html'), '<!doctype html><html></html>');
  makeExecutable(path.join(backendDir, 'adapters', 'freecad', 'src', 'dawn_cad_agent_freecad', '__init__.py'));
  fs.mkdirSync(path.join(backendDir, 'lib'), { recursive: true });

  const resolved = resolveBackendCommand({
    isPackaged: true,
    resourcesPath: resources,
    repoRoot: path.join(root, 'repo'),
    platform: 'linux',
    environ: {
      PATH: '/usr/bin',
      LD_LIBRARY_PATH: '/host/lib',
      DAWN_CAD_STUDIO_GEOMETRY_WORKER: 'python',
      DAWN_CAD_STUDIO_DIST: '/host/dist',
      PYTHONPATH: '/host/python',
    },
  });
  assert.equal(resolved.exists, true);
  assert.equal(resolved.mode, 'packaged');
  assert.equal(resolved.command, path.join(backendDir, 'dawn-cad-studio'));
  assert.equal(resolved.staticDist, path.join(backendDir, 'ui', 'dist'));
  assert.equal(resolved.env.DAWN_CAD_STUDIO_GEOMETRY_WORKER, undefined);
  assert.equal(resolved.env.DAWN_CAD_STUDIO_DIST, undefined);
  assert.equal(resolved.env.PYTHONPATH, undefined);
  assert.equal(
    resolved.env.LD_LIBRARY_PATH,
    path.join(backendDir, 'lib') + path.delimiter + '/host/lib',
  );
  assert.equal(
    resolved.env.DAWN_CAD_FREECAD_SYS_PATH,
    path.join(backendDir, 'adapters', 'freecad', 'src'),
  );
  assert.equal(resolved.env.DAWN_CAD_STUDIO_CREDENTIAL_STORE, 'auto');

  const overridden = resolveBackendCommand({
    isPackaged: true,
    resourcesPath: resources,
    repoRoot: path.join(root, 'repo'),
    platform: 'linux',
    environ: {
      PATH: '/usr/bin',
      DAWN_CAD_STUDIO_CREDENTIAL_STORE: 'file',
    },
  });
  assert.equal(overridden.env.DAWN_CAD_STUDIO_CREDENTIAL_STORE, 'file');
});

test('resolveBackendCommand prefers the development release binary and ui/dist', (t) => {
  const root = temporaryDirectory(t);
  const repo = path.join(root, 'repo');
  makeExecutable(path.join(repo, 'backend', 'target', 'release', 'dawn-cad-studio'));
  makeExecutable(path.join(repo, 'backend', 'target', 'debug', 'dawn-cad-studio'));
  writeFile(path.join(repo, 'ui', 'dist', 'index.html'), '<!doctype html><html></html>');

  const resolved = resolveBackendCommand({
    isPackaged: false,
    resourcesPath: path.join(root, 'resources'),
    repoRoot: repo,
    platform: 'linux',
    environ: {},
  });
  assert.equal(resolved.exists, true);
  assert.equal(resolved.mode, 'development-release');
  assert.equal(resolved.command, path.join(repo, 'backend', 'target', 'release', 'dawn-cad-studio'));
  assert.equal(resolved.staticDist, path.join(repo, 'ui', 'dist'));
});

test('a relative DAWN_CAD_STUDIO_BACKEND resolves against the repository root everywhere', (t) => {
  const root = temporaryDirectory(t);
  const repo = path.join(root, 'repo');
  const binary = path.join(repo, 'backend', 'target', 'release', 'dawn-cad-studio');
  makeExecutable(binary);
  writeFile(path.join(repo, 'ui', 'dist', 'index.html'), '<!doctype html><html></html>');
  const environ = { DAWN_CAD_STUDIO_BACKEND: '../backend/target/release/dawn-cad-studio' };

  // The dev preflight and the Electron launcher must agree even though the
  // dev launcher runs with cwd=ui/.
  assert.equal(developmentBackendOverride(environ, path.join(repo, 'ui')), binary);
  const resolved = resolveBackendCommand({
    isPackaged: false,
    resourcesPath: path.join(root, 'resources'),
    repoRoot: repo,
    platform: 'linux',
    environ,
  });
  assert.equal(resolved.exists, true);
  assert.equal(resolved.command, binary);
  assert.equal(resolved.mode, 'development-override');
});

test('resolveBackendCommand reports actionable instructions when artifacts are missing', (t) => {
  const root = temporaryDirectory(t);
  const resolved = resolveBackendCommand({
    isPackaged: false,
    resourcesPath: path.join(root, 'resources'),
    repoRoot: path.join(root, 'repo'),
    platform: 'linux',
    environ: {},
  });
  assert.equal(resolved.exists, false);
  assert.match(resolved.instructions, /cargo build|npm run build/);
});

test('desktop PATH augmentation preserves precedence and adds user installs without a shell', () => {
  const environ = {
    PATH: '/custom/bin:/usr/bin',
    HOME: '/home/synthetic-desktop',
    XDG_DATA_HOME: '/home/synthetic-desktop/.local/share',
    CODEX_HOME: '/home/synthetic-desktop/.codex',
    CLAUDE_CONFIG_DIR: '/home/synthetic-desktop/.claude',
  };
  const augmented = augmentDesktopPath(environ, {
    platform: 'linux',
    home: environ.HOME,
  });
  const entries = augmented.PATH.split(path.delimiter);
  // Existing entries stay first and are not duplicated.
  assert.deepEqual(entries.slice(0, 2), ['/custom/bin', '/usr/bin']);
  assert.equal(entries.filter((entry) => entry === '/usr/bin').length, 1);
  for (const expected of [
    '/home/synthetic-desktop/.local/bin',
    '/home/synthetic-desktop/.npm-global/bin',
    '/usr/local/bin',
    '/home/linuxbrew/.linuxbrew/bin',
  ]) {
    assert.ok(entries.includes(expected), `${expected} missing from ${augmented.PATH}`);
  }
  // The authentication homes are preserved untouched.
  assert.equal(augmented.HOME, '/home/synthetic-desktop');
  assert.equal(augmented.XDG_DATA_HOME, '/home/synthetic-desktop/.local/share');
  assert.equal(augmented.CODEX_HOME, '/home/synthetic-desktop/.codex');
  assert.equal(augmented.CLAUDE_CONFIG_DIR, '/home/synthetic-desktop/.claude');
  // The caller's environment is not mutated.
  assert.equal(environ.PATH, '/custom/bin:/usr/bin');
  // The list is data only: no shell startup command is added.
  assert.equal(augmented.SHELL, undefined);
  assert.equal(augmented.BASH_ENV, undefined);
  assert.equal(augmented.ENV, undefined);
  assert.ok(desktopPathDirectories({ home: environ.HOME, platform: 'linux' }).length > 0);
});

test('the packaged backend environment keeps the desktop PATH and auth homes', (t) => {
  const root = temporaryDirectory(t);
  const resources = path.join(root, 'resources');
  const backendDir = path.join(resources, 'backend');
  makeExecutable(path.join(backendDir, 'dawn-cad-studio'));
  writeFile(path.join(backendDir, 'ui', 'dist', 'index.html'), '<!doctype html><html></html>');
  const resolved = resolveBackendCommand({
    isPackaged: true,
    resourcesPath: resources,
    repoRoot: path.join(root, 'repo'),
    platform: 'linux',
    environ: {
      PATH: '/usr/bin:/bin',
      HOME: '/home/synthetic-desktop',
      CODEX_HOME: '/home/synthetic-desktop/.codex',
      CLAUDE_CONFIG_DIR: '/home/synthetic-desktop/.claude',
    },
  });
  const entries = resolved.env.PATH.split(path.delimiter);
  assert.deepEqual(entries.slice(0, 2), ['/usr/bin', '/bin']);
  assert.ok(entries.includes('/home/synthetic-desktop/.local/bin'));
  assert.equal(resolved.env.HOME, '/home/synthetic-desktop');
  assert.equal(resolved.env.CODEX_HOME, '/home/synthetic-desktop/.codex');
  assert.equal(resolved.env.CLAUDE_CONFIG_DIR, '/home/synthetic-desktop/.claude');
});

test('pickFreePort returns a usable loopback port number', async () => {
  const port = await pickFreePort();
  assert.ok(Number.isInteger(port));
  assert.ok(port >= 1 && port <= 65535);
});

test('origin validation accepts only the exact loopback origin', () => {
  const trusted = 'http://127.0.0.1:43210';
  for (const value of [
    `${trusted}/`,
    `${trusted}/api/studio/health`,
    `${trusted}/conversations/abc?x=1#fragment`,
  ]) {
    assert.equal(isTrustedOriginUrl(value, trusted), true, value);
  }
  for (const value of [
    'http://127.0.0.1:43211/',
    'https://127.0.0.1:43210/',
    'http://localhost:43210/',
    'http://[::1]:43210/',
    'http://127.0.0.1:43210@evil.example/',
    'http://127.0.0.1:43210.evil.example/',
    'file:///tmp/index.html',
    'data:text/html,<html></html>',
    'javascript:alert(1)',
    'not a url',
  ]) {
    assert.equal(isTrustedOriginUrl(value, trusted), false, value);
  }
  assert.equal(loopbackOrigin('http://127.0.0.1:43210'), 'http://127.0.0.1:43210');
  assert.equal(loopbackOrigin('https://localhost:43210/path'), 'https://localhost:43210');
  assert.equal(loopbackOrigin('ftp://127.0.0.1:43210'), null);
});

test('validateConnectionValue keeps the token but requires a loopback origin', () => {
  assert.deepEqual(validateConnectionValue({ baseUrl: 'http://127.0.0.1:8765', token: TOKEN }), {
    baseUrl: 'http://127.0.0.1:8765',
    token: TOKEN,
  });
  assert.throws(
    () => validateConnectionValue({ baseUrl: 'http://evil.example', token: TOKEN }),
    /loopback/,
  );
  assert.throws(
    () => validateConnectionValue({ baseUrl: 'http://127.0.0.1:8765', token: 'short' }),
    /token/,
  );
  assert.throws(() => validateConnectionValue(null), /malformed/);
});

test('validateIpcSender requires the trusted window, main frame and origin', () => {
  const trusted = 'http://127.0.0.1:43210';
  const mainFrame = { url: `${trusted}/` };
  const webContents = { mainFrame, isDestroyed: () => false };
  const win = { webContents };
  const event = { sender: webContents, senderFrame: mainFrame };

  assert.equal(validateIpcSender(event, win, trusted), true);
  assert.throws(
    () => validateIpcSender({ sender: { isDestroyed: () => false }, senderFrame: mainFrame }, win, trusted),
    /not the trusted window/,
  );
  assert.throws(
    () => validateIpcSender({ sender: webContents, senderFrame: { url: `${trusted}/` } }, win, trusted),
    /main frame/,
  );
  const evilFrame = { url: 'http://127.0.0.1:9999/' };
  const evilContents = { mainFrame: evilFrame, isDestroyed: () => false };
  const evilWin = { webContents: evilContents };
  assert.throws(
    () => validateIpcSender(
      { sender: evilContents, senderFrame: evilFrame },
      evilWin,
      trusted,
    ),
    /origin mismatch/,
  );
  assert.throws(
    () => validateIpcSender({ sender: { ...webContents, isDestroyed: () => true }, senderFrame: mainFrame }, win, trusted),
    /unavailable/,
  );
});

test('attachSecurityPolicy denies off-origin navigation, popups and webviews', () => {
  const handlers = new Map();
  const webContents = {
    on(event, handler) {
      handlers.set(event, handler);
    },
    removeListener() {},
    setWindowOpenHandler(handler) {
      this.windowOpenHandler = handler;
    },
    mainFrame: { url: 'http://127.0.0.1:43210/' },
  };
  const win = { webContents };
  attachSecurityPolicy(win, 'http://127.0.0.1:43210');

  const blocked = { prevented: false, preventDefault() { this.prevented = true; } };
  handlers.get('will-navigate')(blocked, 'http://evil.example/');
  assert.equal(blocked.prevented, true);

  const allowed = { prevented: false, preventDefault() { this.prevented = true; } };
  handlers.get('will-navigate')(allowed, 'http://127.0.0.1:43210/settings');
  assert.equal(allowed.prevented, false);

  const redirect = { prevented: false, preventDefault() { this.prevented = true; } };
  handlers.get('will-redirect')(redirect, 'http://127.0.0.1:43211/');
  assert.equal(redirect.prevented, true);

  const webview = { prevented: false, preventDefault() { this.prevented = true; } };
  handlers.get('will-attach-webview')(webview);
  assert.equal(webview.prevented, true);

  assert.deepEqual(webContents.windowOpenHandler(), { action: 'deny' });
});

test('key links open only allowlisted https pages, outside the app', async () => {
  const { externalLinkUrl, denyPopupsOpeningExternally } = require('../security.cjs');
  assert.equal(externalLinkUrl('https://opencode.ai/console'), 'https://opencode.ai/console');
  assert.equal(externalLinkUrl('https://console.anthropic.com/settings/keys'), 'https://console.anthropic.com/settings/keys');
  for (const bad of [
    'http://opencode.ai/console',
    'https://opencode.ai.evil.example/',
    'https://user:pw@opencode.ai/',
    'https://opencode.ai:8443/',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://evil.example/',
    'not a url',
  ]) {
    assert.equal(externalLinkUrl(bad), null, bad);
  }
  const opened = [];
  const handler = denyPopupsOpeningExternally((url) => opened.push(url));
  assert.deepEqual(handler({ url: 'https://openrouter.ai/keys' }), { action: 'deny' });
  assert.deepEqual(handler({ url: 'https://evil.example/' }), { action: 'deny' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opened, ['https://openrouter.ai/keys']);
});

test('the preload exposes only the validated dawncad bridge', async () => {
  const calls = [];
  const exposed = {};
  const source = fs.readFileSync(PRELOAD_PATH, 'utf8');
  const context = {
    require(id) {
      assert.equal(id, 'electron');
      return {
        contextBridge: {
          exposeInMainWorld(name, value) {
            exposed[name] = value;
          },
        },
        ipcRenderer: {
          async invoke(channel) {
            calls.push(channel);
            if (channel === 'dawncad:get-connection') {
              return { baseUrl: 'http://127.0.0.1:43210', token: TOKEN };
            }
            return { text: 'backend line\n', bytes: 13, truncated: false, maxBytes: 262144 };
          },
        },
      };
    },
    URL,
    TextEncoder,
    Object,
    Error,
    Number,
    String,
    Promise,
  };
  vm.runInNewContext(source, context, { filename: PRELOAD_PATH });

  assert.deepEqual(Object.keys(exposed), ['dawncad']);
  assert.deepEqual(Object.keys(exposed.dawncad).sort(), ['getBackendLog', 'getConnection']);
  const connection = await exposed.dawncad.getConnection();
  assert.equal(connection.baseUrl, 'http://127.0.0.1:43210');
  assert.equal(connection.token, TOKEN);
  const snapshot = await exposed.dawncad.getBackendLog();
  assert.equal(snapshot.text, 'backend line\n');
  assert.equal(snapshot.bytes, 13);
  assert.equal(snapshot.truncated, false);
  assert.equal(snapshot.maxBytes, 262144);
  assert.deepEqual(calls, ['dawncad:get-connection', 'dawncad:get-backend-log']);
});

test('the preload rejects a non-loopback connection and a malformed log', async () => {
  const source = fs.readFileSync(PRELOAD_PATH, 'utf8');
  const exposed = {};
  let mode = 'connection';
  const context = {
    require() {
      return {
        contextBridge: {
          exposeInMainWorld(_name, value) {
            exposed.dawncad = value;
          },
        },
        ipcRenderer: {
          async invoke() {
            if (mode === 'connection') {
              return { baseUrl: 'http://evil.example', token: TOKEN };
            }
            return { text: 'x', bytes: -1, truncated: false, maxBytes: 262144 };
          },
        },
      };
    },
    URL,
    TextEncoder,
    Object,
    Error,
    Number,
    String,
    Promise,
  };
  vm.runInNewContext(source, context, { filename: PRELOAD_PATH });

  await assert.rejects(() => exposed.dawncad.getConnection(), /non-loopback/);
  mode = 'log';
  await assert.rejects(() => exposed.dawncad.getBackendLog(), /malformed/);
});

test('scrubSecrets removes literals, environment assignments and bearer headers', () => {
  const secret = 'token-value-0123456789';
  const nonce = 'nonce-value-0123456789';
  const output = scrubSecrets(
    `token=${secret}\n` +
    `DAWN_CAD_STUDIO_TOKEN=${secret}\n` +
    `DAWN_CAD_STUDIO_LAUNCH_NONCE=${nonce}\n` +
    `Authorization: Bearer ${secret}\n` +
    `plain ${secret} and ${nonce}\n`,
    [secret, nonce],
  );
  assert.ok(!output.includes(secret));
  assert.ok(!output.includes(nonce));
  assert.equal((output.match(/\[redacted\]/g) || []).length >= 5, true);
});

test('RotatingLog rotates at the limit and keeps at most maxFiles files', (t) => {
  const directory = temporaryDirectory(t);
  const log = new RotatingLog({ dir: directory, maxBytes: 1024, maxFiles: 3 });
  for (let index = 0; index < 12; index += 1) {
    log.write(`line-${String(index).padStart(2, '0')} ${'x'.repeat(400)}\n`);
  }
  const files = log.existingFiles();
  assert.equal(files.length, 3);
  for (const file of files) {
    assert.ok(fs.statSync(file).size <= 1024, `${file} exceeds the limit`);
  }
  assert.ok(fs.existsSync(`${log.filePath}.1`));
  assert.ok(fs.existsSync(`${log.filePath}.2`));
  assert.ok(!fs.existsSync(`${log.filePath}.3`));
  const current = fs.readFileSync(log.filePath, 'utf8');
  assert.match(current, /line-11/);
  assert.equal(fs.statSync(log.filePath).mode & 0o777, 0o600);
});

test('RotatingLog scrubs the token before writing and in the dialog tail', (t) => {
  const directory = temporaryDirectory(t);
  const log = new RotatingLog({ dir: directory, maxBytes: 4096, maxFiles: 2, secrets: [TOKEN, NONCE] });
  log.write(`backend says ${TOKEN} and ${NONCE}\n`);
  log.write(`DAWN_CAD_STUDIO_TOKEN=${TOKEN}\n`);
  log.write(`Authorization: Bearer ${TOKEN}\n`);
  log.write('\u001b[32;1mstats\u001b[0m\n');
  const contents = fs.readFileSync(log.filePath, 'utf8');
  assert.ok(!contents.includes(TOKEN));
  assert.ok(!contents.includes(NONCE));
  assert.ok(!contents.includes('\u001b['));
  assert.match(contents, /stats/);
  assert.equal(log.tail(10).some((line) => line.includes(TOKEN)), false);
  assert.ok(log.tail(10).some((line) => line.includes('[redacted]')));
});

test('readTail is bounded, reports truncation and never exposes a path', (t) => {
  const directory = temporaryDirectory(t);
  const log = new RotatingLog({ dir: directory });
  log.write(`${'a'.repeat(4000)}\nnewest-marker\n`);
  const snapshot = log.readTail(1024);
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.maxBytes, 1024);
  assert.ok(snapshot.bytes <= 1024);
  assert.ok(snapshot.text.includes('newest-marker'));
  assert.deepEqual(Object.keys(snapshot).sort(), ['bytes', 'maxBytes', 'text', 'truncated']);
  assert.ok(!snapshot.text.includes(path.sep + 'backend.log'));
});

test('a missing log reads as an empty snapshot rather than an exception', (t) => {
  const directory = temporaryDirectory(t);
  const log = new RotatingLog({ dir: directory });
  const snapshot = log.readTail(4096);
  assert.deepEqual(snapshot, { text: '', bytes: 0, truncated: false, maxBytes: 4096 });
});

test('formatStartupFailure names the log and the last lines without a token', () => {
  const body = formatStartupFailure({
    reason: 'The backend did not become ready.',
    logPath: '/home/user/.config/dawn-cad-studio/logs/backend.log',
    lines: ['first', `Authorization: Bearer ${TOKEN}`, 'last'],
    tailLines: 2,
    secrets: [TOKEN],
  });
  assert.match(body, /did not become ready/);
  assert.match(body, /Log file: /);
  assert.match(body, /last/);
  assert.ok(!body.includes(TOKEN));
  const reported = reportStartupFailure({
    dialog: { showErrorBox() {} },
    logger: { filePath: '/tmp/backend.log', tail: () => ['last'] },
    reason: 'failed',
    console: { error() {} },
  });
  assert.match(reported, /failed/);
  assert.match(reported, /last/);
});

async function startHealthServer({ nonce = null, status = 'ok' } = {}) {
  const server = http.createServer((request, response) => {
    if (request.url !== HEALTH_PATH) {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{"code":"not_found"}');
      return;
    }
    const headers = { 'content-type': 'application/json' };
    if (nonce) headers[LAUNCH_NONCE_HEADER] = nonce;
    response.writeHead(200, headers);
    response.end(JSON.stringify({ status, service: 'dawn-cad-studio' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    port: address.port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('waitForHealth accepts a matching launch nonce', async (t) => {
  const server = await startHealthServer({ nonce: NONCE });
  t.after(server.close);
  const backend = new BackendProcess({
    command: 'unused',
    args: [],
    cwd: '/',
    env: {},
    port: server.port,
    token: TOKEN,
    nonce: NONCE,
    requireLaunchNonce: true,
  });
  const payload = await backend.waitForHealth(2_000);
  assert.equal(payload.status, 'ok');
  assert.equal(backend.ready, true);
});

test('waitForHealth refuses a health response without the launch nonce', async (t) => {
  const server = await startHealthServer({ nonce: null });
  t.after(server.close);
  const backend = new BackendProcess({
    command: 'unused',
    args: [],
    cwd: '/',
    env: {},
    port: server.port,
    token: TOKEN,
    nonce: NONCE,
    requireLaunchNonce: true,
  });
  await assert.rejects(() => backend.waitForHealth(300), /did not respond/);
  assert.equal(backend.ready, false);
});

test('waitForHealth fails immediately when the child already exited', async () => {
  const backend = new BackendProcess({
    command: 'unused',
    args: [],
    cwd: '/',
    env: {},
    port: 1,
    token: TOKEN,
    nonce: NONCE,
    requireLaunchNonce: true,
  });
  backend.exited = true;
  backend.exitCode = 2;
  await assert.rejects(() => backend.waitForHealth(2_000), /exited before reporting health/);
});

function loadMainWithFakeElectron() {
  const ipcHandlers = new Map();
  const state = { window: null };
  class FakeBrowserWindow {
    constructor(options) {
      this.options = options;
      this.shown = false;
      this.loaded = null;
      this.events = new Map();
      this.webContents = {
        mainFrame: { url: 'about:blank' },
        listeners: new Map(),
        on(event, handler) {
          this.listeners.set(event, handler);
        },
        removeListener(event) {
          this.listeners.delete(event);
        },
        setWindowOpenHandler(handler) {
          this.windowOpenHandler = handler;
        },
      };
      state.window = this;
    }

    on(event, handler) {
      this.events.set(event, handler);
    }

    once(event, handler) {
      this.events.set(event, handler);
    }

    show() {
      this.shown = true;
    }

    isMinimized() {
      return false;
    }

    restore() {}
    focus() {}

    loadURL(url) {
      this.loaded = url;
    }
  }

  const permissionCalls = [];
  const fakeSession = {
    setPermissionRequestHandler(handler) {
      permissionCalls.push(['request', handler]);
    },
    setPermissionCheckHandler(handler) {
      permissionCalls.push(['check', handler]);
    },
    setDevicePermissionHandler(handler) {
      permissionCalls.push(['device', handler]);
    },
    setDisplayMediaRequestHandler(handler) {
      permissionCalls.push(['display', handler]);
    },
  };
  const electron = {
    app: {
      isPackaged: false,
      getVersion: () => '0.1.0',
      getPath: () => '/tmp',
      requestSingleInstanceLock: () => true,
      setAppUserModelId() {},
      enableSandbox() {},
      on() {},
      whenReady: () => Promise.resolve(),
      quit() {},
      exit() {},
    },
    BrowserWindow: FakeBrowserWindow,
    dialog: { showErrorBox() {} },
    ipcMain: {
      handle(channel, handler) {
        ipcHandlers.set(channel, handler);
      },
      removeHandler(channel) {
        ipcHandlers.delete(channel);
      },
    },
    nativeTheme: { shouldUseDarkColors: true },
    session: { defaultSession: fakeSession },
  };
  const realRequire = createRequire(path.join(SHELL_ROOT, 'main.cjs'));
  const context = {
    require(id) {
      return id === 'electron' ? electron : realRequire(id);
    },
    module: { exports: {} },
    exports: {},
    __dirname: SHELL_ROOT,
    __filename: path.join(SHELL_ROOT, 'main.cjs'),
    process,
    console,
    Buffer,
    URL,
    TextEncoder,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(SHELL_ROOT, 'main.cjs'), 'utf8'),
    context,
    { filename: 'main.cjs' },
  );
  return { main: context.module.exports, state, ipcHandlers, permissionCalls };
}

test('the main process creates the specified window and wires the bridge', () => {
  const { main, state, ipcHandlers, permissionCalls } = loadMainWithFakeElectron();
  const origin = 'http://127.0.0.1:43210';
  const win = main.createWindow(origin, TOKEN);

  assert.equal(win.options.width, 1280);
  assert.equal(win.options.height, 820);
  assert.equal(win.options.minWidth, 640);
  assert.equal(win.options.minHeight, 480);
  assert.equal(win.options.frame, true);
  assert.equal(win.options.webPreferences.contextIsolation, true);
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  assert.equal(win.options.webPreferences.webviewTag, false);
  assert.equal(win.options.webPreferences.preload, PRELOAD_PATH);
  assert.equal(win.loaded, `${origin}/`);
  assert.deepEqual(win.webContents.windowOpenHandler(), { action: 'deny' });
  assert.equal(state.window, win);

  assert.ok(ipcHandlers.has('dawncad:get-connection'));
  assert.ok(ipcHandlers.has('dawncad:get-backend-log'));
  win.webContents.mainFrame.url = `${origin}/`;
  const connection = ipcHandlers.get('dawncad:get-connection')({
    sender: win.webContents,
    senderFrame: win.webContents.mainFrame,
  });
  assert.equal(connection.baseUrl, origin);
  assert.equal(connection.token, TOKEN);
  assert.throws(
    () => ipcHandlers.get('dawncad:get-connection')({
      sender: win.webContents,
      senderFrame: { url: 'http://evil.example/' },
    }),
    /main frame/,
  );

  main.installPermissionPolicy();
  assert.equal(permissionCalls.length, 4);
  for (const [, handler] of permissionCalls) {
    if (handler.length >= 3) {
      let allowed = null;
      handler({}, 'camera', (value) => { allowed = value; });
      assert.equal(allowed, false);
    } else if (handler.length === 2) {
      let result = null;
      handler({}, (value) => { result = value; });
      assert.equal(result !== null && Object.keys(result).length, 0);
    } else {
      assert.equal(handler(), false);
    }
  }
});

test('the electron-builder config pins the app id, product name and icon', () => {
  const config = require('../../electron-builder.cjs');
  assert.equal(config.appId, 'dev.dawncad.studio');
  assert.equal(config.productName, 'Dawn CAD');
  assert.deepEqual(config.linux.target, ['AppImage']);
  assert.equal(config.extraResources[0].to, 'backend');
  const icon = path.join(UI_ROOT, config.directories.buildResources, config.linux.icon);
  assert.ok(fs.existsSync(icon), `missing icon: ${icon}`);
  for (const size of ['512x512.png', '256x256.png', '32x32.png']) {
    assert.ok(
      fs.existsSync(path.join(UI_ROOT, config.directories.buildResources, size)),
      `missing ${size}`,
    );
  }
});

test('the electron-builder config excludes frontend node_modules and shell has no third-party requires', () => {
  const config = require('../../electron-builder.cjs');
  assert.ok(
    Array.isArray(config.files) && config.files.includes('!node_modules/**'),
    'electron-builder.cjs must exclude !node_modules/** from app.asar',
  );
  const runtimeFiles = fs.readdirSync(SHELL_ROOT)
    .filter((name) => name.endsWith('.cjs') && name !== 'dev.cjs');
  assert.ok(runtimeFiles.length > 0);
  const requirePattern = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const name of runtimeFiles) {
    const source = fs.readFileSync(path.join(SHELL_ROOT, name), 'utf8');
    let match;
    while ((match = requirePattern.exec(source)) !== null) {
      const specifier = match[1];
      const allowed = specifier === 'electron'
        || specifier.startsWith('node:')
        || specifier.startsWith('./');
      assert.ok(
        allowed,
        `shell/${name} requires external package "${specifier}", which is excluded from app.asar`,
      );
    }
  }
});

test('the default rotation limits match the SPEC', () => {
  assert.equal(DEFAULT_MAX_BYTES, 1024 * 1024);
  assert.equal(DEFAULT_MAX_FILES, 5);
});
