#!/usr/bin/env node
// Build the Linux AppImage for the Tauri v2 desktop shell.
//
// The native backend and built UI are staged by `stage-backend.mjs` into
// `packaging/stage/backend/` and copied intact into the AppDir at
// `resources/backend/`. The Tauri binary lives at `usr/bin/<EXE_NAME>` and
// `AppRun` points the shell at the bundled resources.
//
// Usage (from ui/ or anywhere):
//   node packaging/linux/pack-tauri.mjs
//   node packaging/linux/pack-tauri.mjs --skip-tauri-build
//
// Environment:
//   DAWN_CAD_CHANNEL=dev             build the isolated `Dawn CAD (dev)` package
//   DAWN_CAD_APPIMAGE_RUNTIME        explicit AppImage runtime-x64 path
//   CARGO_TARGET_DIR                 optional cargo target directory
//
// This script has no external npm dependencies and never publishes anything.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(HERE, '..', '..');
const REPO_ROOT = path.resolve(UI_ROOT, '..');
const RELEASE_DIR = path.join(UI_ROOT, 'packaging', 'release');
const APPDIR = path.join(RELEASE_DIR, 'tauri-appdir');
const LOG_TAIL_LIMIT = 4000;

const LEGAL_DOCUMENTS = [
  { source: 'LICENSE-MIT', target: 'licenses/LICENSE-MIT' },
  { source: 'LICENSE-APACHE', target: 'licenses/LICENSE-APACHE' },
  { source: 'NOTICE', target: 'licenses/NOTICE' },
  { source: 'THIRD_PARTY_NOTICES.md', target: 'licenses/THIRD_PARTY_NOTICES.md' },
  { source: 'licenses/LGPL-2.1-OCCT.txt', target: 'licenses/LGPL-2.1-OCCT.txt' },
  { source: 'DISCLAIMER.md', target: 'licenses/DISCLAIMER.md' },
  { source: 'PRIVACY.md', target: 'licenses/PRIVACY.md' },
  { source: 'SECURITY.md', target: 'licenses/SECURITY.md' },
  { source: 'CHANGELOG.md', target: 'licenses/CHANGELOG.md' },
];

const USAGE = `Usage: node packaging/linux/pack-tauri.mjs [options]

Options:
  --skip-tauri-build   reuse an existing ui/src-tauri/target/release/dawn-cad-tauri
  -h, --help           show this help

Environment:
  DAWN_CAD_CHANNEL=dev        package as "Dawn CAD (dev)"
  DAWN_CAD_APPIMAGE_RUNTIME   explicit AppImage runtime-x64 path
`;

function parseArguments(argv) {
  const options = { skipTauriBuild: false, help: false };
  for (const argument of argv) {
    switch (argument) {
      case '--skip-tauri-build':
        options.skipTauriBuild = true;
        break;
      case '-h':
      case '--help':
        options.help = true;
        break;
      default:
        throw new Error(`unknown argument: ${argument}`);
    }
  }
  return options;
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isExecutableFile(candidate) {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function ensureDir(directory) {
  fs.mkdirSync(directory, { recursive: true });
}

function chmod(mode, target) {
  fs.chmodSync(target, mode & 0o777);
}

function copyFile(source, target, mode) {
  ensureDir(path.dirname(target));
  fs.copyFileSync(source, target);
  if (mode !== undefined) chmod(mode, target);
}

function writeFile(target, contents, mode) {
  ensureDir(path.dirname(target));
  fs.writeFileSync(target, contents);
  if (mode !== undefined) chmod(mode, target);
}

function copyTreePreserving(sourceRoot, targetRoot) {
  ensureDir(path.dirname(targetRoot));
  fs.cpSync(sourceRoot, targetRoot, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
    verbatimSymlinks: true,
  });
  // `fs.cpSync` does not promise mode preservation for every file type, so
  // copy execute/read bits explicitly. Symlinks are left untouched.
  const stack = [''];
  while (stack.length > 0) {
    const relative = stack.pop();
    const sourceDir = relative ? path.join(sourceRoot, relative) : sourceRoot;
    const targetDir = relative ? path.join(targetRoot, relative) : targetRoot;
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      const nextRelative = relative ? path.join(relative, entry.name) : entry.name;
      const source = path.join(sourceDir, entry.name);
      const target = path.join(targetDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        const mode = fs.lstatSync(source).mode & 0o777;
        try { chmod(mode, target); } catch { /* best effort */ }
        stack.push(nextRelative);
        continue;
      }
      if (entry.isFile()) {
        const mode = fs.lstatSync(source).mode & 0o777;
        try { chmod(mode, target); } catch { /* best effort */ }
      }
    }
  }
}

function findInPath(executable) {
  const raw = String(process.env.PATH || '');
  for (const directory of raw.split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, executable);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function readDirectorySorted(directory) {
  try {
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function findCachedElectronBuilderFile(relativeParts) {
  const cacheRoot = path.join(os.homedir(), '.cache', 'electron-builder');
  for (const appimageDir of readDirectorySorted(cacheRoot).filter((name) => name.startsWith('appimage-'))) {
    const appimagePath = path.join(cacheRoot, appimageDir);
    for (const innerDir of readDirectorySorted(appimagePath).filter((name) => name.startsWith('appimage-'))) {
      const candidate = path.join(appimagePath, innerDir, ...relativeParts);
      if (isExecutableFile(candidate)) return candidate;
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

function locateMksquashfs() {
  const fromPath = findInPath('mksquashfs');
  if (fromPath) return fromPath;
  const cached = findCachedElectronBuilderFile(['linux-x64', 'mksquashfs']);
  if (cached) return cached;
  throw new Error(
    'mksquashfs was not found in PATH or under ~/.cache/electron-builder/appimage-*/appimage-*/linux-x64/',
  );
}

function locateRuntime() {
  const configured = String(process.env.DAWN_CAD_APPIMAGE_RUNTIME || '').trim();
  if (configured) {
    const resolved = path.resolve(configured);
    if (!isFile(resolved)) throw new Error(`DAWN_CAD_APPIMAGE_RUNTIME is not a file: ${resolved}`);
    return resolved;
  }
  const cached = findCachedElectronBuilderFile(['runtime-x64']);
  if (cached) return cached;
  throw new Error(
    'the AppImage runtime-x64 was not found; set DAWN_CAD_APPIMAGE_RUNTIME or populate ~/.cache/electron-builder/appimage-*',
  );
}

function resolveTauriBinary() {
  const candidates = [];
  if (process.env.CARGO_TARGET_DIR) {
    const targetDir = path.resolve(UI_ROOT, process.env.CARGO_TARGET_DIR);
    candidates.push(path.join(targetDir, 'release', 'dawn-cad-tauri'));
  }
  candidates.push(path.join(UI_ROOT, 'src-tauri', 'target', 'release', 'dawn-cad-tauri'));
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  throw new Error(
    `the Tauri release binary is missing (looked at ${candidates.join(', ')}); ` +
    'run cargo build --release --manifest-path src-tauri/Cargo.toml first',
  );
}

function catalogPermissions(root) {
  const entries = [];
  const stack = [''];
  while (stack.length > 0) {
    const relative = stack.pop();
    const directory = relative ? path.join(root, relative) : root;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const nextRelative = relative ? path.join(relative, entry.name) : entry.name;
      const fullPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const target = fs.readlinkSync(fullPath);
        entries.push({ relative: nextRelative, kind: 'symlink', target });
      } else if (entry.isDirectory()) {
        entries.push({ relative: nextRelative, kind: 'directory', mode: fs.lstatSync(fullPath).mode & 0o777 });
        stack.push(nextRelative);
      } else if (entry.isFile()) {
        entries.push({ relative: nextRelative, kind: 'file', mode: fs.lstatSync(fullPath).mode & 0o777 });
      }
    }
  }
  return entries;
}

function verifyPreservedTree(sourceRoot, targetRoot) {
  for (const entry of catalogPermissions(sourceRoot)) {
    const target = path.join(targetRoot, entry.relative);
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch {
      throw new Error(`the copied backend is missing ${entry.relative}`);
    }
    if (entry.kind === 'symlink') {
      if (!stat.isSymbolicLink()) throw new Error(`the backend symlink was not preserved: ${entry.relative}`);
      const link = fs.readlinkSync(target);
      if (link !== entry.target) {
        throw new Error(`the backend symlink target changed for ${entry.relative}`);
      }
    } else if (entry.kind === 'file') {
      if (!stat.isFile()) throw new Error(`the backend file was not copied: ${entry.relative}`);
      if ((stat.mode & 0o777) !== entry.mode) {
        // Re-assert mode when the runtime did not preserve it.
        try { chmod(entry.mode, target); } catch { /* best effort */ }
      }
    }
  }
}

function buildTauri(isDevChannel) {
  const manifest = path.join(UI_ROOT, 'src-tauri', 'Cargo.toml');
  const buildEnv = { ...process.env };
  if (isDevChannel) {
    // A distinct identifier isolates app config/log/data directories, WebKit
    // local storage/IndexedDB and the single-instance lock from production.
    buildEnv.TAURI_CONFIG = JSON.stringify({
      productName: 'Dawn CAD (dev)',
      identifier: 'dev.dawncad.studio.dev',
    });
  }
  console.log(`[tauri-pack] cargo build --release --manifest-path ${path.relative(UI_ROOT, manifest)}`);
  const result = spawnSync('cargo', ['build', '--release', '--manifest-path', manifest], {
    cwd: UI_ROOT,
    stdio: 'inherit',
    env: buildEnv,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`cargo build failed with status ${result.status}`);
  }
}

function squashfs(mksquashfs, appdir, output, compression) {
  const args = [
    appdir,
    output,
    '-root-owned',
    '-noappend',
    '-comp', compression,
    '-b', '1M',
  ];
  const result = spawnSync(mksquashfs, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = `${result.stderr || ''}\n${result.stdout || ''}`.trim().slice(-LOG_TAIL_LIMIT);
    throw new Error(`mksquashfs (-comp ${compression}) failed with status ${result.status}:\n${detail}`);
  }
}

function appendFile(source, target) {
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const sourceFd = fs.openSync(source, 'r');
  const targetFd = fs.openSync(target, 'a');
  try {
    let read = 0;
    while ((read = fs.readSync(sourceFd, buffer, 0, buffer.length, null)) > 0) {
      fs.writeSync(targetFd, buffer, 0, read);
    }
  } finally {
    fs.closeSync(sourceFd);
    fs.closeSync(targetFd);
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const descriptor = fs.openSync(filePath, 'r');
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

function assembleAppDir({ exeName, productName, desktopName, isDevChannel, tauriBinary }) {
  fs.rmSync(APPDIR, { recursive: true, force: true });
  ensureDir(APPDIR);

  // Binary
  copyFile(tauriBinary, path.join(APPDIR, 'usr', 'bin', exeName), 0o755);

  // Bundled backend, preserved intact (symlinks + executable bits).
  const stageBackend = path.join(UI_ROOT, 'packaging', 'stage', 'backend');
  const targetBackend = path.join(APPDIR, 'resources', 'backend');
  copyTreePreserving(stageBackend, targetBackend);
  verifyPreservedTree(stageBackend, targetBackend);

  // Legal documents
  for (const { source, target } of LEGAL_DOCUMENTS) {
    const sourcePath = path.join(REPO_ROOT, source);
    if (!isFile(sourcePath)) continue;
    copyFile(sourcePath, path.join(APPDIR, target), 0o644);
  }

  // Icons
  const iconsRoot = path.join(UI_ROOT, 'packaging', 'icons');
  copyFile(path.join(iconsRoot, '512x512.png'), path.join(APPDIR, `${exeName}.png`), 0o644);
  copyFile(path.join(iconsRoot, '512x512.png'), path.join(APPDIR, '.DirIcon'), 0o644);
  for (const size of ['32x32', '256x256', '512x512']) {
    copyFile(
      path.join(iconsRoot, `${size}.png`),
      path.join(APPDIR, 'usr', 'share', 'icons', 'hicolor', size, 'apps', `${exeName}.png`),
      0o644,
    );
  }

  // Desktop entry
  const desktop = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${productName}`,
    'Comment=Local-first mechanical design agent',
    'Keywords=cad;mechanical;design;step;stl;',
    `Exec=${exeName} %U`,
    `Icon=${exeName}`,
    'Terminal=false',
    'Categories=Engineering;',
    `StartupWMClass=${exeName}`,
    '',
  ].join('\n');
  writeFile(path.join(APPDIR, desktopName), desktop, 0o644);

  // AppRun
  const appRunLines = [
    '#!/bin/sh',
    'set -eu',
    'HERE="$(dirname "$(readlink -f "$0")")"',
    'export APPDIR="$HERE"',
    'export DAWN_CAD_RESOURCES_DIR="$HERE/resources"',
  ];
  if (isDevChannel) {
    appRunLines.push('export DAWN_CAD_CHANNEL=dev');
  }
  appRunLines.push(`exec "$HERE/usr/bin/${exeName}" "$@"`);
  writeFile(path.join(APPDIR, 'AppRun'), `${appRunLines.join('\n')}\n`, 0o755);
}

function main(argv) {
  const options = parseArguments(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const stageBackend = path.join(UI_ROOT, 'packaging', 'stage', 'backend');
  const stagedBinary = path.join(stageBackend, 'dawn-cad-studio');
  if (!isFile(stagedBinary)) {
    throw new Error(
      `the native backend stage is missing at ${stagedBinary}; ` +
      'run `node packaging/linux/stage-backend.mjs` first.',
    );
  }
  if (!isFile(path.join(UI_ROOT, 'dist', 'index.html'))) {
    throw new Error('the UI bundle is missing at ui/dist; run `npm run build` first.');
  }

  const isDevChannel = process.env.DAWN_CAD_CHANNEL === 'dev';
  if (!options.skipTauriBuild) {
    buildTauri(isDevChannel);
  }
  const tauriBinary = resolveTauriBinary();
  const PRODUCT_NAME = isDevChannel ? 'Dawn CAD (dev)' : 'Dawn CAD';
  const EXE_NAME = isDevChannel ? 'dawn-cad-dev' : 'dawn-cad-studio';
  const ARTIFACT_NAME = isDevChannel ? 'Dawn CAD (dev).AppImage' : 'Dawn CAD.AppImage';
  const DESKTOP_NAME = isDevChannel ? 'dawn-cad-dev.desktop' : 'dawn-cad-studio.desktop';

  assembleAppDir({
    exeName: EXE_NAME,
    productName: PRODUCT_NAME,
    desktopName: DESKTOP_NAME,
    isDevChannel,
    tauriBinary,
  });

  const mksquashfs = locateMksquashfs();
  const runtime = locateRuntime();
  ensureDir(RELEASE_DIR);
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dawn-cad-tauri-pack-'));
  const squashfsFile = path.join(temporaryRoot, 'image.squashfs');
  const artifact = path.join(RELEASE_DIR, ARTIFACT_NAME);
  try {
    console.log(`[tauri-pack] mksquashfs=${mksquashfs}`);
    try {
      squashfs(mksquashfs, APPDIR, squashfsFile, 'xz');
    } catch (xzError) {
      console.warn(`[tauri-pack] xz compression failed; retrying with gzip: ${xzError.message.split('\n')[0]}`);
      fs.rmSync(squashfsFile, { force: true });
      squashfs(mksquashfs, APPDIR, squashfsFile, 'gzip');
    }

    fs.rmSync(artifact, { force: true });
    fs.copyFileSync(runtime, artifact);
    appendFile(squashfsFile, artifact);
    chmod(0o755, artifact);

    const bytes = fs.statSync(artifact).size;
    const digest = sha256File(artifact);
    console.log(`[tauri-pack] AppImage: ${artifact}`);
    console.log(`[tauri-pack] size: ${bytes} bytes (${(bytes / (1024 * 1024)).toFixed(2)} MB)`);
    console.log(`[tauri-pack] sha256: ${digest}`);
    return 0;
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (cause) {
  console.error(`[tauri-pack] ${cause instanceof Error ? cause.message : cause}`);
  process.exitCode = 1;
}
