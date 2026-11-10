#!/usr/bin/env node
// Headless smoke test for the built Linux AppImage.
//
// The AppImage is extracted with `--appimage-extract` (no FUSE, no X server).
// The packaged `resources/backend/dawn-cad-studio` is then started directly against
// an isolated temporary data/home directory and the bundled `ui/dist` is
// served through `--static-dist`, exactly as the Electron shell does. The
// smoke checks:
//
//   * the payload: binary digest, static bundle, OCCT RPATH closure, FreeCAD
//     adapter, no stray Python runtime outside the adapter;
//   * health plus the launch-nonce echo;
//   * the UI root and one hashed JS asset from the backend origin;
//   * the unauthenticated refusal;
//   * the OpenCascade and FreeCAD L-bracket builds through `/design`;
//   * a real section;
//   * a STEP export/import round trip.
//
// FreeCAD itself is not bundled. A release host has FreeCADCmd installed;
// `--allow-missing-freecad` downgrades that one check to a reported skip.
//
// Usage: node packaging/linux/smoke-appimage.mjs [options]

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(HERE, '..', '..');
const DEFAULT_RELEASE_DIR = path.join(UI_ROOT, 'packaging', 'release');
const L_BRACKET_VOLUME_MM3 = 28_440.0;
const VOLUME_REL_TOLERANCE = 1e-6;
const HEALTH_PATH = '/api/studio/health';
const LAUNCH_NONCE_HEADER = 'x-dawn-cad-launch-nonce';

function usage() {
  return [
    'Usage: node packaging/linux/smoke-appimage.mjs [options]',
    '',
    'Options:',
    '  --appimage <path>          AppImage to test (default: newest ui/packaging/release/*.AppImage)',
    '  --timeout <seconds>        backend readiness timeout (default 60)',
    '  --freecad-path <dir>       directory containing FreeCADCmd (default: PATH)',
    '  --allow-missing-freecad    report the FreeCAD build as skipped when FreeCADCmd is absent',
    '  --require-freecad          require FreeCAD (the default; overrides --allow-missing-freecad)',
    '  --keep                     keep the extracted temporary tree',
    '  -h, --help                 show this help',
  ].join('\n');
}

function takeValue(remaining, argument) {
  const value = remaining.shift();
  if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
  return value;
}

function parseArguments(argv) {
  const options = {
    appimage: null,
    timeoutSeconds: 60,
    freecadDirectory: null,
    allowMissingFreecad: false,
    keep: false,
    help: false,
  };
  const remaining = [...argv];
  while (remaining.length > 0) {
    const argument = remaining.shift();
    switch (argument) {
      case '--appimage':
        options.appimage = path.resolve(takeValue(remaining, argument));
        break;
      case '--timeout': {
        const value = Number(takeValue(remaining, argument));
        if (!Number.isFinite(value) || value <= 0) throw new Error('--timeout must be positive');
        options.timeoutSeconds = value;
        break;
      }
      case '--freecad-path':
        options.freecadDirectory = path.resolve(takeValue(remaining, argument));
        break;
      case '--allow-missing-freecad':
        options.allowMissingFreecad = true;
        break;
      case '--require-freecad':
        options.allowMissingFreecad = false;
        break;
      case '--keep':
        options.keep = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`unknown argument: ${argument}`);
    }
  }
  return options;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let read = 0;
    while ((read = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

function walkFiles(root) {
  const files = [];
  const stack = [''];
  while (stack.length > 0) {
    const relative = stack.pop();
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const next = relative ? path.join(relative, entry.name) : entry.name;
      if (entry.isSymbolicLink()) {
        try {
          if (fs.statSync(path.join(root, next)).isFile()) files.push(next);
        } catch {
          // broken link
        }
        continue;
      }
      if (entry.isDirectory()) stack.push(next);
      else if (entry.isFile()) files.push(next);
    }
  }
  return files;
}

function discoverAppImage(explicit) {
  if (explicit) {
    if (!fs.existsSync(explicit) || !fs.statSync(explicit).isFile()) {
      throw new Error(`AppImage not found: ${explicit}`);
    }
    return explicit;
  }
  if (!fs.existsSync(DEFAULT_RELEASE_DIR)) {
    throw new Error(`release directory not found: ${DEFAULT_RELEASE_DIR}; build the AppImage first`);
  }
  const candidates = fs.readdirSync(DEFAULT_RELEASE_DIR)
    .filter((name) => name.endsWith('.AppImage'))
    .map((name) => path.join(DEFAULT_RELEASE_DIR, name))
    .sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs);
  if (candidates.length === 0) throw new Error(`no AppImage found under ${DEFAULT_RELEASE_DIR}`);
  return candidates[0];
}

function assertNoPythonRuntime(backend) {
  const offenders = [];
  for (const relative of walkFiles(backend)) {
    const normalized = relative.split(path.sep).join('/');
    const base = path.basename(relative).toLowerCase();
    if (normalized.startsWith('adapters/freecad/')) {
      if (/^python(?:[0-9.]*)?(?:\.exe)?$/.test(base) || /^libpython/.test(base)) {
        offenders.push(relative);
      }
      continue;
    }
    if (/^libpython/.test(base) || /^python(?:[0-9.]*)?(?:\.exe)?$/.test(base)) {
      offenders.push(relative);
    } else if (base.endsWith('.py') || base.endsWith('.pyc') || base.endsWith('.pyo')) {
      offenders.push(relative);
    } else if (normalized.split('/').includes('site-packages')) {
      offenders.push(relative);
    }
  }
  if (offenders.length > 0) {
    throw new Error(
      'the packaged backend contains a Python runtime/bytecode outside the FreeCAD adapter:\n  ' +
      offenders.join('\n  '),
    );
  }
}

function verifyPackagedDist(packagedDist, sourceDist) {
  if (!fs.existsSync(sourceDist)) {
    throw new Error(`the source UI bundle is missing at ${sourceDist}; run npm run build`);
  }
  const packagedFiles = walkFiles(packagedDist)
    .map((relative) => relative.split(path.sep).join('/'))
    .sort();
  const sourceFiles = walkFiles(sourceDist)
    .map((relative) => relative.split(path.sep).join('/'))
    .sort();
  const missing = sourceFiles.filter((relative) => !packagedFiles.includes(relative));
  const extra = packagedFiles.filter((relative) => !sourceFiles.includes(relative));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `the packaged UI does not match the latest ui/dist (missing: ${missing.join(', ') || 'none'}; ` +
      `stale extra: ${extra.join(', ') || 'none'})`,
    );
  }
  for (const relative of sourceFiles) {
    const expected = sha256File(path.join(sourceDist, ...relative.split('/')));
    const actual = sha256File(path.join(packagedDist, ...relative.split('/')));
    if (expected !== actual) {
      throw new Error(`the packaged UI file is stale: ${relative}`);
    }
  }
  console.log(
    `[appimage-smoke] packaged UI matches ui/dist: ${sourceFiles.length} files, same SHA-256`,
  );
}

function verifyPayload(backend, metadata) {
  const binary = path.join(backend, metadata.binary || 'dawn-cad-studio');
  if (!fs.existsSync(binary)) throw new Error(`packaged backend binary is missing: ${binary}`);
  if (typeof metadata.binarySha256 !== 'string' || sha256File(binary) !== metadata.binarySha256) {
    throw new Error('the packaged dawn-cad-studio binary digest does not match native-build.json');
  }

  const staticDist = path.join(backend, metadata.staticRoot || path.join('ui', 'dist'));
  if (!fs.existsSync(path.join(staticDist, 'index.html'))) {
    throw new Error(`packaged UI is missing at ${staticDist}`);
  }
  verifyPackagedDist(staticDist, path.join(UI_ROOT, 'dist'));

  const libraries = Array.isArray(metadata.sharedLibraries) ? metadata.sharedLibraries : [];
  const missing = Array.isArray(metadata.sharedLibraryMissing) ? metadata.sharedLibraryMissing : [];
  if (missing.length > 0) {
    throw new Error(`the staged shared-library closure is incomplete: ${missing.join(', ')}`);
  }
  const libDir = path.join(backend, 'lib');
  for (const library of libraries) {
    const target = path.join(libDir, library.name);
    if (!fs.existsSync(target)) throw new Error(`bundled OCCT library is missing: ${library.name}`);
    if (sha256File(target) !== library.sha256) {
      throw new Error(`bundled OCCT library digest mismatch: ${library.name}`);
    }
  }
  if (libraries.length > 0 && metadata.rpath === '$ORIGIN/lib' && process.platform === 'linux') {
    const ldd = spawnSync('ldd', [binary], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
      shell: false,
    });
    if (ldd.error) throw new Error(`ldd could not inspect the packaged runtime: ${ldd.error.message}`);
    const unresolved = String(ldd.stdout || '').split(/\r?\n/).filter((line) => /not found/.test(line));
    if (unresolved.length > 0) {
      throw new Error(`the packaged runtime has unresolved libraries:\n  ${unresolved.join('\n  ')}`);
    }
    const outside = String(ldd.stdout || '')
      .split(/\r?\n/)
      .filter((line) => /libTK[A-Za-z0-9_]*\.so/.test(line) && !line.includes(libDir));
    if (outside.length > 0) {
      throw new Error(
        'the packaged runtime resolves OCCT libraries outside resources/backend/lib:\n  ' +
        outside.join('\n  '),
      );
    }
    console.log(`[appimage-smoke] RPATH closure ok: ${libraries.length} OCCT libraries from ${libDir}`);
  }

  const adapterRoot = path.join(backend, 'adapters', 'freecad');
  for (const required of [
    path.join(adapterRoot, 'src', 'dawn_cad_agent_freecad', '__init__.py'),
    path.join(adapterRoot, 'src', 'dawn_cad_agent', '__init__.py'),
    path.join(adapterRoot, 'mod', 'DawnCAD', 'InitGui.py'),
    path.join(adapterRoot, 'vendor.json'),
  ]) {
    if (!fs.existsSync(required)) throw new Error(`bundled FreeCAD adapter is incomplete: ${required}`);
  }
  const vendor = metadata.freeCadAdapter?.vendor;
  if (vendor?.state === 'vendored') {
    const vendorDir = path.join(adapterRoot, vendor.sitePackages || '');
    for (const name of Array.isArray(vendor.packages) ? vendor.packages : []) {
      if (!fs.existsSync(path.join(vendorDir, name))) {
        throw new Error(`bundled FreeCAD dependency is missing: ${name}`);
      }
    }
  }
  assertNoPythonRuntime(backend);
  console.log(
    `[appimage-smoke] payload ok: ${libraries.length} OCCT libs, FreeCAD adapter ` +
    `(${metadata.freeCadAdapter?.vendor?.state || 'unknown'}), no stray Python runtime`,
  );
  return { binary, staticDist };
}

function request(port, method, requestPath, {
  token,
  payload,
  bodyBytes,
  contentType = 'application/json',
  timeout = 30_000,
} = {}) {
  return new Promise((resolve, reject) => {
    const body = bodyBytes !== undefined
      ? Buffer.from(bodyBytes)
      : payload === undefined ? null : Buffer.from(JSON.stringify(payload));
    const headers = { Accept: 'application/json' };
    if (body) {
      headers['Content-Type'] = contentType;
      headers['Content-Length'] = String(body.length);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const call = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers, timeout },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const raw = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(raw.toString('utf8'));
          } catch {
            // non-JSON response
          }
          resolve({ status: response.statusCode, headers: response.headers, body: raw, json });
        });
      },
    );
    call.on('timeout', () => call.destroy(new Error(`request timed out: ${method} ${requestPath}`)));
    call.on('error', reject);
    if (body) call.write(body);
    call.end();
  });
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForHealth(port, child, timeoutSeconds, captured, nonce) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `backend exited before health (code ${child.exitCode}):\n${captured.join('\n')}`,
      );
    }
    try {
      const response = await request(port, 'GET', HEALTH_PATH, { timeout: 2_000 });
      if (
        response.status === 200
        && response.json
        && response.json.status === 'ok'
        && response.headers[LAUNCH_NONCE_HEADER] === nonce
      ) {
        return response.json;
      }
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`backend did not become healthy in ${timeoutSeconds}s:\n${captured.join('\n')}`);
}

function findFreeCadDirectory(configured) {
  if (configured) return configured;
  for (const directory of String(process.env.PATH || '').split(path.delimiter)) {
    if (!directory) continue;
    for (const name of ['FreeCADCmd', 'freecadcmd']) {
      try {
        if (fs.statSync(path.join(directory, name)).isFile()) return directory;
      } catch {
        // keep searching
      }
    }
  }
  return null;
}

async function startBackend({ binary, staticDist, temporaryRoot, timeoutSeconds, freecadDirectory }) {
  const dataDir = path.join(temporaryRoot, 'data');
  const homeDir = path.join(temporaryRoot, 'home');
  const xdgDir = path.join(temporaryRoot, 'xdg');
  const cwd = path.join(temporaryRoot, 'cwd');
  for (const directory of [dataDir, homeDir, xdgDir, cwd]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  const port = await pickFreePort();
  const token = `dawn-cad-appimage-smoke-${crypto.randomBytes(16).toString('hex')}`;
  const nonce = crypto.randomBytes(24).toString('base64url');
  const captured = [];
  const pathValue = freecadDirectory
    ? [...new Set([freecadDirectory, '/usr/bin', '/bin', '/usr/local/bin'])].join(':')
    : '/usr/bin:/bin';
  const env = {
    PATH: pathValue,
    HOME: homeDir,
    XDG_DATA_HOME: xdgDir,
    DAWN_CAD_STUDIO_DATA_DIR: dataDir,
    DAWN_CAD_AGENT_DATA_DIR: dataDir,
    DAWN_CAD_STUDIO_TOKEN: token,
    DAWN_CAD_STUDIO_LAUNCH_NONCE: nonce,
    DAWN_CAD_FREECAD_SYS_PATH: path.join(path.dirname(binary), 'adapters', 'freecad', 'src'),
    TMPDIR: temporaryRoot,
    TEMP: temporaryRoot,
    TMP: temporaryRoot,
    LC_ALL: 'C.UTF-8',
  };
  for (const key of ['PYTHONPATH', 'PYTHONHOME', 'DAWN_CAD_STUDIO_GEOMETRY_WORKER', 'DAWN_CAD_STUDIO_DIST']) {
    if (key in env) delete env[key];
  }
  const child = spawn(
    binary,
    ['--host', '127.0.0.1', '--port', String(port), '--static-dist', staticDist],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout.on('data', (chunk) => captured.push(chunk.toString('utf8').trimEnd()));
  child.stderr.on('data', (chunk) => captured.push(chunk.toString('utf8').trimEnd()));
  console.log(
    `[appimage-smoke] backend: data=${dataDir} cwd=${cwd} PATH="${pathValue}" ` +
    `(no repository/venv path)`,
  );
  const health = await waitForHealth(port, child, timeoutSeconds, captured, nonce);
  return { child, port, token, nonce, health, captured };
}

function stopBackend(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  });
}

function lBracketRequest(provider) {
  return {
    provider,
    template: {
      template: 'l_bracket',
      width: 60.0,
      depth: 45.0,
      height: 40.0,
      wall: 6.0,
    },
  };
}

function volumeMatches(volume) {
  if (typeof volume !== 'number' || !Number.isFinite(volume)) return false;
  return Math.abs(volume - L_BRACKET_VOLUME_MM3) / L_BRACKET_VOLUME_MM3 <= VOLUME_REL_TOLERANCE;
}

async function checkDesign(port, token, provider) {
  let response;
  try {
    response = await request(port, 'POST', '/api/studio/design', {
      token,
      payload: lBracketRequest(provider),
      timeout: 180_000,
    });
  } catch (cause) {
    throw new Error(`${provider} design request failed: ${cause.message}`);
  }
  if (response.status !== 200) {
    const detail = response.json
      ? JSON.stringify(response.json).slice(0, 600)
      : response.body.toString('utf8').slice(0, 600);
    throw new Error(`${provider} design returned HTTP ${response.status}: ${detail}`);
  }
  const design = response.json;
  if (!design || typeof design.design_id !== 'string') {
    throw new Error(`${provider} design returned no design_id`);
  }
  const volume = design.measured?.volume_mm3;
  if (!volumeMatches(volume)) {
    throw new Error(`${provider} measured volume ${String(volume)} != ${L_BRACKET_VOLUME_MM3} mm3`);
  }
  const measuredBy = String(design.measured_by || '');
  if (provider === 'opencascade' && !measuredBy.startsWith('OpenCascade')) {
    throw new Error(`${provider} reported measured_by=${measuredBy}`);
  }
  if (provider === 'freecad' && measuredBy !== 'FreeCAD') {
    throw new Error(`${provider} reported measured_by=${measuredBy}`);
  }
  console.log(
    `[appimage-smoke] ${provider} L-bracket ok: volume ${volume} mm3, ` +
    `measured_by ${measuredBy}, design_id ${design.design_id.slice(0, 12)}…`,
  );
  return design;
}

async function checkDrawing(port, token, designId, provider) {
  const response = await request(
    port,
    'GET',
    `/api/studio/design/${designId}/drawing?views=front,top,right,iso`,
    { token, timeout: 120_000 },
  );
  if (response.status !== 200) {
    throw new Error(
      `${provider} drawing returned HTTP ${response.status}: ` +
      `${JSON.stringify(response.json || '').slice(0, 400)}`,
    );
  }
  const views = Array.isArray(response.json?.views) ? response.json.views : [];
  if (views.length !== 4) throw new Error(`${provider} drawing returned ${views.length} views`);
  const names = new Set(views.map((view) => view.name));
  for (const expected of ['front', 'top', 'right', 'iso']) {
    if (!names.has(expected)) throw new Error(`${provider} drawing has no ${expected} view`);
  }
  let points = 0;
  for (const view of views) {
    if (!Array.isArray(view.visible) || view.visible.length === 0) {
      throw new Error(`${provider} drawing view ${view.name} has no visible polylines`);
    }
    if (view.truncated === true) {
      throw new Error(`${provider} drawing view ${view.name} was truncated`);
    }
    points += Number(view.point_count || 0);
  }
  if (!(points > 0)) throw new Error(`${provider} drawing has no points`);
  console.log(
    `[appimage-smoke] HLR ok (${provider}): ${views.length} views, ${points} points`,
  );
}

async function checkSection(port, token, designId) {
  const response = await request(
    port,
    'GET',
    `/api/studio/design/${designId}/section?plane=XZ&offset=4`,
    { token, timeout: 120_000 },
  );
  if (response.status !== 200) {
    throw new Error(`section returned HTTP ${response.status}: ${JSON.stringify(response.json || '').slice(0, 400)}`);
  }
  const section = response.json || {};
  if (section.area_exact !== true) throw new Error('section did not report an exact area');
  if (typeof section.area_mm2 !== 'number' || !(section.area_mm2 > 0)) {
    throw new Error(`section area is not positive: ${String(section.area_mm2)}`);
  }
  if (!Number.isInteger(section.outer_loop_count) || !Number.isInteger(section.inner_loop_count)) {
    throw new Error('section did not report outer/inner loop counts');
  }
  console.log(
    `[appimage-smoke] section ok: XZ@4 area ${section.area_mm2} mm2 (exact), ` +
    `outer ${section.outer_loop_count}, inner ${section.inner_loop_count}`,
  );
}

async function checkStepRoundTrip(port, token, design) {
  const exported = await request(port, 'POST', '/api/studio/export', {
    token,
    payload: { design_id: design.design_id, format: 'step' },
    timeout: 180_000,
  });
  if (
    exported.status !== 200
    || !exported.body.toString('utf8').startsWith('ISO-10303-21;')
  ) {
    throw new Error(`STEP export returned HTTP ${exported.status}`);
  }
  const expectedDigest = exported.headers['x-studio-digest'];
  const imported = await request(port, 'POST', '/api/studio/import', {
    token,
    bodyBytes: exported.body,
    contentType: 'application/step',
    timeout: 180_000,
  });
  if (imported.status !== 200) {
    throw new Error(`STEP import returned HTTP ${imported.status}: ${JSON.stringify(imported.json || '').slice(0, 400)}`);
  }
  if (expectedDigest && imported.json?.step_sha256 !== expectedDigest) {
    throw new Error('STEP import digest does not match the export digest');
  }
  const solids = design.measured?.solid_count;
  if (typeof solids === 'number' && imported.json?.solids !== solids) {
    throw new Error(`STEP import solids ${imported.json?.solids} != design solids ${solids}`);
  }
  console.log(
    `[appimage-smoke] STEP round trip ok: ${exported.body.length} bytes, ` +
    `${imported.json?.solids} solid(s)`,
  );
}

async function main(argv) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (cause) {
    console.error(`[appimage-smoke] ${cause.message}`);
    console.error(usage());
    return 2;
  }
  if (options.help) {
    console.log(usage());
    return 0;
  }

  let temporaryRoot = '';
  let child = null;
  const freecadDirectory = findFreeCadDirectory(options.freecadDirectory);
  let phaseData = null;
  try {
    const appimage = discoverAppImage(options.appimage);
    console.log(`[appimage-smoke] AppImage: ${appimage}`);
    console.log(`[appimage-smoke] size: ${fs.statSync(appimage).size} bytes`);
    console.log(`[appimage-smoke] sha256: ${sha256File(appimage)}`);

    temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dawn-cad-appimage-smoke-'));
    const extraction = spawnSync(appimage, ['--appimage-extract'], {
      cwd: temporaryRoot,
      env: { ...process.env, HOME: path.join(temporaryRoot, 'home') },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
      timeout: 300_000,
    });
    if (extraction.status !== 0) {
      const detail = `${extraction.stderr || ''}\n${extraction.stdout || ''}`.trim().slice(-4000);
      throw new Error(`AppImage extraction failed (status ${extraction.status}):\n${detail}`);
    }

    const backend = path.join(temporaryRoot, 'squashfs-root', 'resources', 'backend');
    const metadataPath = path.join(backend, 'native-build.json');
    if (!fs.existsSync(metadataPath)) throw new Error(`packaged metadata is missing: ${metadataPath}`);
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    const payload = verifyPayload(backend, metadata);

    phaseData = await startBackend({
      binary: payload.binary,
      staticDist: payload.staticDist,
      temporaryRoot,
      timeoutSeconds: options.timeoutSeconds,
      freecadDirectory,
    });
    child = phaseData.child;
    const health = phaseData.health;
    console.log(`[appimage-smoke] health ok: ${JSON.stringify(health)}`);
    if (health.design_available !== true) {
      throw new Error('health reports design_available=false; the native kernel is not linked');
    }

    const root = await request(phaseData.port, 'GET', '/');
    const html = root.body.toString('utf8');
    if (root.status !== 200 || !/<html/i.test(html)) {
      throw new Error(`GET / returned ${root.status}; the packaged UI was not served`);
    }
    if (!String(root.headers['content-type'] || '').startsWith('text/html')) {
      throw new Error(`GET / content-type is ${root.headers['content-type']}`);
    }
    const csp = String(root.headers['content-security-policy'] || '');
    if (!csp.includes("default-src 'self'") || !csp.includes("script-src 'self'")) {
      throw new Error('the UI response is missing the expected CSP');
    }
    console.log('[appimage-smoke] packaged UI root ok (text/html, CSP)');

    const assetMatch = /<script[^>]+src="([^"]+\.js)"/i.exec(html);
    if (!assetMatch) throw new Error('the packaged index.html names no JS asset');
    const asset = await request(phaseData.port, 'GET', assetMatch[1]);
    if (asset.status !== 200 || asset.body.length === 0) {
      throw new Error(`the packaged JS asset ${assetMatch[1]} returned ${asset.status}`);
    }
    console.log(`[appimage-smoke] packaged asset ok: ${assetMatch[1]} (${asset.body.length} bytes)`);

    const refused = await request(phaseData.port, 'POST', '/api/studio/preview', {
      payload: { kind: 'box', parameters: { size_x: 20, size_y: 30, size_z: 40 } },
    });
    if (refused.status !== 401) {
      throw new Error(`unauthenticated preview returned ${refused.status}, expected 401`);
    }
    console.log('[appimage-smoke] unauthenticated refusal ok');

    const occtDesign = await checkDesign(phaseData.port, phaseData.token, 'opencascade');
    await checkDrawing(phaseData.port, phaseData.token, occtDesign.design_id, 'opencascade');
    await checkSection(phaseData.port, phaseData.token, occtDesign.design_id);
    await checkStepRoundTrip(phaseData.port, phaseData.token, occtDesign);

    if (freecadDirectory) {
      const freecadDesign = await checkDesign(phaseData.port, phaseData.token, 'freecad');
      await checkDrawing(phaseData.port, phaseData.token, freecadDesign.design_id, 'freecad');
      await checkSection(phaseData.port, phaseData.token, freecadDesign.design_id);
      await checkStepRoundTrip(phaseData.port, phaseData.token, freecadDesign);
    } else if (options.allowMissingFreecad) {
      console.log('[appimage-smoke] SKIP: FreeCADCmd is not installed and --allow-missing-freecad was set');
    } else {
      throw new Error(
        'FreeCADCmd is not installed; the FreeCAD L-bracket smoke is required. ' +
        'Install FreeCAD or pass --allow-missing-freecad for a developer host.',
      );
    }

    console.log(`[appimage-smoke] PASS (${appimage})`);
    return 0;
  } catch (cause) {
    console.error(`[appimage-smoke] FAIL: ${cause instanceof Error ? cause.message : cause}`);
    if (phaseData && phaseData.captured.length > 0) {
      console.error(`[appimage-smoke] backend output:\n${phaseData.captured.join('\n')}`);
    }
    return 1;
  } finally {
    if (child) await stopBackend(child);
    if (temporaryRoot && !options.keep) {
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    } else if (temporaryRoot) {
      console.log(`[appimage-smoke] kept extraction: ${temporaryRoot}`);
    }
  }
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((cause) => {
    console.error('[appimage-smoke] unexpected failure:', cause);
    process.exit(1);
  });
