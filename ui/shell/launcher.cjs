// Dawn CAD — desktop launch logic, independent of Electron.
//
// Responsibilities (SPEC §10.1–10.4, §10.9):
//   * pick a free loopback port;
//   * mint a 24-byte base64url bearer token and a launch nonce;
//   * resolve the bundled or development `dawn-cad-studio` binary and `ui/dist`;
//   * spawn the backend with `--host`, `--port` and `--static-dist`, passing
//     the token and nonce through the environment only;
//   * wait for `/api/studio/health` and require the launch-nonce echo;
//   * stop the child on quit.
//
// Everything here is Electron-free so the same logic runs under `node:test`
// without installing the desktop dependencies. `main.cjs` owns the window.

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const TRUSTED_HOST = '127.0.0.1';
const TOKEN_BYTES = 24;
const HEALTH_PATH = '/api/studio/health';
const LAUNCH_NONCE_ENV = 'DAWN_CAD_STUDIO_LAUNCH_NONCE';
const LAUNCH_NONCE_HEADER = 'x-dawn-cad-launch-nonce';
const TOKEN_ENV = 'DAWN_CAD_STUDIO_TOKEN';
const CREDENTIAL_STORE_ENV = 'DAWN_CAD_STUDIO_CREDENTIAL_STORE';
const STATIC_DIST_FLAG = '--static-dist';
const READINESS_TIMEOUT_MS = 15_000;
const READINESS_POLL_MS = 250;
const HEALTH_REQUEST_TIMEOUT_MS = 1_500;
const SHUTDOWN_GRACE_MS = 3_000;

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const PACKAGED_ENV_KEYS_TO_REMOVE = [
  'PYTHONPATH',
  'PYTHONHOME',
  'DAWN_CAD_STUDIO_PYTHON',
  'DAWN_CAD_STUDIO_DEV_BACKEND',
  'DAWN_CAD_STUDIO_GEOMETRY_WORKER',
  'DAWN_CAD_STUDIO_REPO_ROOT',
  'DAWN_CAD_STUDIO_DIST',
];

function backendBinaryName(platform = process.platform) {
  return platform === 'win32' ? 'dawn-cad-studio.exe' : 'dawn-cad-studio';
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isDirectory(candidate) {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function isExecutableFile(candidate, platform = process.platform) {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function usableStaticDist(candidate) {
  return isDirectory(candidate) && isFile(path.join(candidate, 'index.html'));
}

function pickFreePort({ host = TRUSTED_HOST, netModule = net } = {}) {
  return new Promise((resolve, reject) => {
    const server = netModule.createServer();
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('failed to acquire a loopback port'));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

/** A 24-byte base64url token (32 characters), as SPEC §10.2 describes. */
function mintToken(bytes = TOKEN_BYTES) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** A second, independent per-launch secret proving the child owns the port. */
function mintLaunchNonce() {
  return mintToken();
}

/**
 * The user and system installation directories a desktop session often
 * omits. The list is deliberately data only: no shell is started, no profile
 * or startup file is sourced, and the application environment is otherwise
 * left untouched.
 */
function desktopPathDirectories({ home = null, platform = process.platform, environ = {} } = {}) {
  const directories = [];
  const seen = new Set();
  const add = (candidate) => {
    if (!candidate) return;
    const key = path.resolve(candidate);
    if (seen.has(key)) return;
    seen.add(key);
    directories.push(key);
  };
  if (home) {
    add(path.join(home, '.local', 'bin'));
    add(path.join(home, 'bin'));
    add(path.join(home, '.opencode', 'bin'));
    add(path.join(home, '.npm-global', 'bin'));
    add(path.join(home, '.bun', 'bin'));
    add(path.join(home, '.volta', 'bin'));
    add(path.join(home, '.nix-profile', 'bin'));
    if (platform !== 'win32') add(path.join(home, '.local', 'share', 'pnpm'));
  }
  if (platform === 'win32') {
    if (environ.APPDATA) add(path.join(environ.APPDATA, 'npm'));
    if (environ.LOCALAPPDATA) add(path.join(environ.LOCALAPPDATA, 'pnpm'));
    if (environ.ProgramFiles) add(path.join(environ.ProgramFiles, 'nodejs'));
  } else {
    if (platform === 'darwin') add('/opt/homebrew/bin');
    else add('/home/linuxbrew/.linuxbrew/bin');
    add('/nix/var/nix/profiles/default/bin');
    add('/usr/local/bin');
    add('/usr/bin');
    add('/bin');
    add('/snap/bin');
  }
  return directories;
}

/**
 * Append the common installation directories to an environment's PATH.
 *
 * Existing entries keep their order, so a deliberate PATH choice still wins.
 * The input environment is never mutated. A missing PATH starts from the
 * common directories only.
 */
function augmentDesktopPath(environ = process.env, { home = null, platform = process.platform } = {}) {
  const original = typeof environ.PATH === 'string' ? environ.PATH : '';
  const entries = original.split(path.delimiter).filter(Boolean);
  const seen = new Set(entries.map((entry) => (platform === 'win32' ? entry.toLowerCase() : entry)));
  for (const directory of desktopPathDirectories({
    home: home || environ.HOME || environ.USERPROFILE || null,
    platform,
    environ,
  })) {
    const key = platform === 'win32' ? directory.toLowerCase() : directory;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(directory);
  }
  return { ...environ, PATH: entries.join(path.delimiter) };
}

/**
 * Build the backend argv and environment.
 *
 * Secrets travel in the environment only: `argv` is visible to every process
 * on the machine and often lands in diagnostics. Existing token/nonce values
 * are replaced, never appended.
 */
function buildBackendInvocation({
  command,
  args = [],
  cwd,
  env = process.env,
  port,
  token,
  nonce,
  staticDist,
} = {}) {
  if (typeof command !== 'string' || command.length === 0) {
    throw new Error('the backend command is missing');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('the backend port is not a valid TCP port');
  }
  if (typeof token !== 'string' || token.length < 16 || token.length > 128 || /\s/.test(token)) {
    throw new Error('the backend token is not valid');
  }
  const fullArgs = [
    ...args,
    '--host', TRUSTED_HOST,
    '--port', String(port),
  ];
  if (staticDist) {
    fullArgs.push(STATIC_DIST_FLAG, staticDist);
  }
  const childEnvironment = { ...env, [TOKEN_ENV]: token };
  if (nonce) childEnvironment[LAUNCH_NONCE_ENV] = nonce;
  else delete childEnvironment[LAUNCH_NONCE_ENV];
  return {
    command,
    args: fullArgs,
    cwd,
    env: childEnvironment,
    port,
    token,
    nonce: nonce ?? null,
    staticDist: staticDist ?? null,
  };
}

/**
 * The packaged environment: native-only, with the bundled OCCT directory and
 * the FreeCAD adapter reachable from the child. Development overrides are
 * removed so a stale shell variable cannot select a Python worker or a
 * different UI bundle in a packaged launch.
 */
function packagedBackendEnvironment({
  resourcesPath,
  environ = process.env,
  platform = process.platform,
} = {}) {
  const env = { ...environ };
  for (const key of PACKAGED_ENV_KEYS_TO_REMOVE) delete env[key];
  const backendDir = path.join(resourcesPath, 'backend');
  const libDir = path.join(backendDir, 'lib');
  if (platform === 'linux' && isDirectory(libDir)) {
    env.LD_LIBRARY_PATH = [libDir, env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  } else if (platform === 'win32') {
    env.PATH = [backendDir, isDirectory(libDir) ? libDir : null, env.PATH]
      .filter(Boolean)
      .join(path.delimiter);
  }
  const adapterSrc = path.join(backendDir, 'adapters', 'freecad', 'src');
  if (isDirectory(adapterSrc)) {
    env.DAWN_CAD_FREECAD_SYS_PATH = adapterSrc;
  }
  if (!String(env[CREDENTIAL_STORE_ENV] || '').trim()) {
    env[CREDENTIAL_STORE_ENV] = 'auto';
  }
  return augmentDesktopPath(env, {
    home: env.HOME || env.USERPROFILE || null,
    platform,
  });
}

function packagedInstructions(candidate) {
  return (
    `The bundled backend is missing at ${candidate}. ` +
    'Build the desktop package with ui/packaging/linux/build-appimage.sh.'
  );
}

/**
 * Resolve `DAWN_CAD_STUDIO_BACKEND` against `ui/`, the directory both
 * `npm run desktop` and the Electron main process run in. A relative override
 * such as `../backend/target/release/dawn-cad-studio` therefore names the same
 * file in the dev preflight and in the launcher.
 */
function developmentBackendOverride(environ = process.env, baseDir = path.join(REPO_ROOT, 'ui')) {
  const explicit = String(environ.DAWN_CAD_STUDIO_BACKEND || '').trim();
  return explicit ? path.resolve(baseDir, explicit) : null;
}

function developmentInstructions(candidate) {
  return (
    `The development backend is not executable at ${candidate}. ` +
    'Build it with `cargo build --release -p dawn-cad-studio --features native-geometry` ' +
    'in backend/, or set DAWN_CAD_STUDIO_BACKEND to the binary to use.'
  );
}

/**
 * Resolve the backend program and the static UI root.
 *
 * Packaged mode reads only `resources/backend/`. Development mode prefers
 * `DAWN_CAD_STUDIO_BACKEND`, then the release and debug `cargo` outputs. The
 * static root is `DAWN_CAD_STUDIO_DIST` in development when it is usable, then
 * `ui/dist`; packaged mode uses the bundled `ui/dist`.
 */
function resolveBackendCommand({
  isPackaged = false,
  resourcesPath = process.resourcesPath,
  repoRoot = REPO_ROOT,
  platform = process.platform,
  environ = process.env,
} = {}) {
  const uiRoot = path.join(repoRoot, 'ui');
  const binaryName = backendBinaryName(platform);

  if (isPackaged) {
    const backendDir = path.join(resourcesPath, 'backend');
    const command = path.join(backendDir, binaryName);
    const staticDist = path.join(backendDir, 'ui', 'dist');
    return {
      command,
      args: [],
      cwd: backendDir,
      env: packagedBackendEnvironment({ resourcesPath, environ, platform }),
      staticDist,
      exists: isExecutableFile(command, platform) && usableStaticDist(staticDist),
      mode: 'packaged',
      instructions: packagedInstructions(command),
    };
  }

  const explicit = developmentBackendOverride(environ, uiRoot);
  let command;
  let mode;
  if (explicit) {
    command = explicit;
    mode = 'development-override';
  } else {
    const release = path.join(repoRoot, 'backend', 'target', 'release', binaryName);
    const debug = path.join(repoRoot, 'backend', 'target', 'debug', binaryName);
    if (isExecutableFile(release, platform)) {
      command = release;
      mode = 'development-release';
    } else {
      command = debug;
      mode = 'development-debug';
    }
  }

  const envDist = String(environ.DAWN_CAD_STUDIO_DIST || '').trim();
  const explicitDist = envDist ? path.resolve(repoRoot, envDist) : null;
  const staticDist = explicitDist && usableStaticDist(explicitDist)
    ? explicitDist
    : path.join(uiRoot, 'dist');

  const devEnv = { ...environ };
  if (!String(devEnv[CREDENTIAL_STORE_ENV] || '').trim()) {
    devEnv[CREDENTIAL_STORE_ENV] = 'auto';
  }

  return {
    command,
    args: [],
    cwd: repoRoot,
    env: augmentDesktopPath(devEnv, { home: environ.HOME || environ.USERPROFILE || null, platform }),
    staticDist,
    exists: isExecutableFile(command, platform) && usableStaticDist(staticDist),
    mode,
    instructions:
      isExecutableFile(command, platform) && usableStaticDist(staticDist)
        ? null
        : !isExecutableFile(command, platform)
          ? developmentInstructions(command)
          : `The development UI is not built at ${staticDist}. Run \`npm run build\` in ui/.`,
  };
}

/**
 * The backend process and its readiness probe.
 *
 * `spawnImpl` and `fetchImpl` are injection points for tests; production uses
 * Node's `child_process.spawn` and the built-in `fetch`.
 */
class BackendProcess {
  constructor({
    command,
    args,
    cwd,
    env,
    port,
    token,
    nonce = null,
    requireLaunchNonce = true,
    logger = null,
    spawnImpl = null,
    fetchImpl = null,
    delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => Date.now(),
  }) {
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.env = env;
    this.port = port;
    this.token = token;
    this.nonce = nonce;
    this.requireLaunchNonce = Boolean(requireLaunchNonce && nonce);
    this.logger = logger;
    this.spawnImpl = spawnImpl;
    this.fetchImpl = fetchImpl;
    this.delay = delay;
    this.now = now;
    this.child = null;
    this.exited = false;
    this.ready = false;
    this.expected = false;
    this.error = null;
    this.exitCode = null;
    this.exitSignal = null;
    this.onUnexpectedExit = null;
  }

  start() {
    try {
      const spawn = this.spawnImpl || require('node:child_process').spawn;
      this.child = spawn(this.command, this.args, {
        cwd: this.cwd,
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (cause) {
      this.error = cause;
      this.exited = true;
      return;
    }
    this.child.on('error', (cause) => {
      this.error = cause;
      this.exited = true;
    });
    if (this.child.stdout && typeof this.child.stdout.on === 'function') {
      this.child.stdout.on('data', (chunk) => this.writeLog(chunk));
    }
    if (this.child.stderr && typeof this.child.stderr.on === 'function') {
      this.child.stderr.on('data', (chunk) => this.writeLog(chunk));
    }
    this.child.on('exit', (code, signal) => {
      this.exited = true;
      this.exitCode = code;
      this.exitSignal = signal;
      if (this.ready && !this.expected && typeof this.onUnexpectedExit === 'function') {
        try {
          this.onUnexpectedExit({ code, signal });
        } catch {
          // Never let an observer throw out of a child-process event.
        }
      }
    });
  }

  writeLog(chunk) {
    if (!this.logger || typeof this.logger.write !== 'function') return;
    try {
      this.logger.write(chunk.toString('utf8'));
    } catch {
      // A log that cannot be written must never take the app down.
    }
  }

  healthUrl() {
    return `http://${TRUSTED_HOST}:${this.port}${HEALTH_PATH}`;
  }

  async waitForHealth(timeoutMs = READINESS_TIMEOUT_MS) {
    const deadline = this.now() + timeoutMs;
    const fetchImpl = this.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
      throw new Error('the runtime has no fetch implementation for the readiness probe');
    }
    const url = this.healthUrl();
    while (this.now() < deadline) {
      if (this.exited) {
        const cause = this.error
          ? this.error.message
          : `exit=${this.exitCode} signal=${this.exitSignal}`;
        throw new Error(`the backend exited before reporting health (${cause})`);
      }
      const remaining = Math.max(1, deadline - this.now());
      try {
        const response = await fetchImpl(url, {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(Math.min(HEALTH_REQUEST_TIMEOUT_MS, remaining)),
        });
        if (response.ok) {
          const payload = await response.json();
          if (payload && payload.status === 'ok') {
            if (this.requireLaunchNonce) {
              const echoed = response.headers.get(LAUNCH_NONCE_HEADER);
              if (echoed !== this.nonce) {
                // A health response without our nonce came from another
                // process already listening on this port. Keep probing until
                // the deadline; a hostile responder cannot complete readiness.
                await this.delay(READINESS_POLL_MS);
                continue;
              }
            }
            this.ready = true;
            return payload;
          }
        }
      } catch {
        // The child may still be starting; retry until the deadline.
      }
      if (this.now() >= deadline) break;
      await this.delay(READINESS_POLL_MS);
    }
    throw new Error(
      `the backend did not respond within ${Math.round(timeoutMs / 1000)} s (port=${this.port})`,
    );
  }

  shutdown(graceMs = SHUTDOWN_GRACE_MS) {
    this.expected = true;
    if (!this.child || this.exited) return;
    try {
      this.child.kill('SIGTERM');
    } catch {
      // ignore
    }
    const forceAfter = setTimeout(() => {
      if (this.child && !this.exited) {
        try {
          this.child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, graceMs);
    if (typeof forceAfter.unref === 'function') forceAfter.unref();
    this.child.once('exit', () => clearTimeout(forceAfter));
  }
}

module.exports = {
  BACKEND_BINARY_NAME: backendBinaryName(),
  HEALTH_PATH,
  LAUNCH_NONCE_ENV,
  LAUNCH_NONCE_HEADER,
  PACKAGED_ENV_KEYS_TO_REMOVE,
  READINESS_TIMEOUT_MS,
  REPO_ROOT,
  SHUTDOWN_GRACE_MS,
  STATIC_DIST_FLAG,
  TOKEN_BYTES,
  TOKEN_ENV,
  TRUSTED_HOST,
  BackendProcess,
  augmentDesktopPath,
  backendBinaryName,
  buildBackendInvocation,
  desktopPathDirectories,
  developmentBackendOverride,
  isExecutableFile,
  mintLaunchNonce,
  mintToken,
  packagedBackendEnvironment,
  pickFreePort,
  resolveBackendCommand,
  usableStaticDist,
};
