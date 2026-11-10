#!/usr/bin/env node
// Dawn CAD — development launcher for the Electron shell.
//
// It checks the two artifacts the shell needs (the Vite bundle and the native
// backend), optionally builds the UI if dist is missing, and starts Electron
// with this package as the application. It never spawns the backend itself:
// the main process remains the only owner of the backend lifecycle and the
// token.

'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { developmentBackendOverride } = require('./launcher.cjs');

const UI_ROOT = path.resolve(__dirname, '..');
const distIndex = path.join(UI_ROOT, 'dist', 'index.html');
const backendCandidates = [
  path.join(UI_ROOT, '..', 'backend', 'target', 'release', 'dawn-cad-studio'),
  path.join(UI_ROOT, '..', 'backend', 'target', 'debug', 'dawn-cad-studio'),
];

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function buildUi() {
  const viteEntry = path.join(UI_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!isFile(viteEntry)) {
    return Promise.reject(new Error(
      `The UI is not built and Vite is not installed at ${viteEntry}. ` +
      'Run `npm install` and `npm run build` in ui/.',
    ));
  }
  console.log('[dawn-cad-studio] UI dist is missing; running the Vite build…');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [viteEntry, 'build'], {
      cwd: UI_ROOT,
      stdio: 'inherit',
      env: process.env,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`vite build exited with code ${code}`));
    });
  });
}

function ensureBackend() {
  const explicit = developmentBackendOverride(process.env, UI_ROOT);
  if (explicit && isFile(explicit)) return;
  if (backendCandidates.some(isFile)) return;
  throw new Error(
    'The native backend is not built. Run `cargo build --release -p dawn-cad-studio ' +
    '--features native-geometry` in backend/, or set DAWN_CAD_STUDIO_BACKEND to an existing binary.',
  );
}

function launchElectron(forwardArgs) {
  let cli;
  try {
    cli = require.resolve('electron/cli.js');
  } catch {
    throw new Error('Electron is not installed; run `npm install` in ui/.');
  }
  const child = spawn(process.execPath, [cli, UI_ROOT, ...forwardArgs], {
    cwd: UI_ROOT,
    stdio: 'inherit',
    env: process.env,
    windowsHide: true,
  });
  child.on('error', (cause) => {
    console.error('[dawn-cad-studio] Electron failed to start:', cause);
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      console.log(`[dawn-cad-studio] Electron exited via ${signal}`);
      process.exit(0);
      return;
    }
    process.exit(code ?? 0);
  });
}

async function main() {
  try {
    if (!isFile(distIndex)) await buildUi();
    ensureBackend();
  } catch (cause) {
    console.error(`[dawn-cad-studio] ${cause instanceof Error ? cause.message : cause}`);
    process.exit(1);
    return;
  }
  launchElectron(process.argv.slice(2));
}

main();
