#!/usr/bin/env node
// Run electron-builder with the repository's config and a forced local-only
// publish mode.
//
// Usage (from ui/):
//   node packaging/linux/pack.mjs [electron-builder arguments]
//
// With no arguments it builds the Linux x64 AppImage. Caller-supplied
// `--publish` flags are removed and replaced with `--publish never`, so this
// script can never upload an artifact.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(HERE, '..', '..');
const CONFIG = path.join(UI_ROOT, 'electron-builder.cjs');
const require = createRequire(import.meta.url);

function findBuilderCli() {
  const candidates = [
    'electron-builder/out/cli/cli.js',
    'electron-builder/out/cli.js',
    'electron-builder/bin/electron-builder.js',
  ];
  for (const candidate of candidates) {
    try {
      return require.resolve(candidate, { paths: [UI_ROOT] });
    } catch {
      // try the next candidate
    }
  }
  throw new Error('electron-builder is not installed; run `npm install` in ui/.');
}

function sanitizePublishArguments(argv) {
  const cleaned = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--publish' || argument === '-p') {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith('-')) index += 1;
      continue;
    }
    if (argument.startsWith('--publish=') || argument.startsWith('-p=')) continue;
    cleaned.push(argument);
  }
  cleaned.push('--publish', 'never');
  return cleaned;
}

function main(argv) {
  if (!fs.existsSync(CONFIG)) {
    throw new Error(`the electron-builder config is missing: ${CONFIG}`);
  }
  const stage = path.join(UI_ROOT, 'packaging', 'stage', 'backend');
  if (!fs.existsSync(path.join(stage, 'dawn-cad-studio')) && !fs.existsSync(path.join(stage, 'dawn-cad-studio.exe'))) {
    throw new Error(
      `the native backend stage is missing at ${stage}; ` +
      'run `node packaging/linux/stage-backend.mjs` first.',
    );
  }
  if (!fs.existsSync(path.join(UI_ROOT, 'dist', 'index.html'))) {
    throw new Error('the UI bundle is missing at ui/dist; run `npm run build` first.');
  }

  const requested = argv.length > 0 ? argv : ['--linux', 'AppImage', '--x64'];
  const args = [
    findBuilderCli(),
    '--config', CONFIG,
    ...sanitizePublishArguments(requested),
  ];
  console.log(`[desktop-pack] electron-builder ${args.slice(1).join(' ')}`);
  const result = spawnSync(process.execPath, args, {
    cwd: UI_ROOT,
    stdio: 'inherit',
    env: process.env,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (cause) {
  console.error(`[desktop-pack] ${cause instanceof Error ? cause.message : cause}`);
  process.exitCode = 1;
}
