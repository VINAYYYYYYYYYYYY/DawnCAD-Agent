#!/usr/bin/env node
// Build and stage the native Dawn CAD backend for the Electron package.
//
// Output (default `ui/packaging/stage/backend/`):
//
//   dawn-cad-studio[.exe]        release binary built with `native-geometry`
//   ui/dist/                 the Vite bundle the backend serves
//   lib/                     the exact OpenCascade shared libraries the binary
//                            links, relocated to `$ORIGIN/lib`
//   adapters/freecad/        the FreeCAD adapter, its `dawn_cad_agent` imports and
//                            the vendored pydantic dependencies
//   native-build.json        digests and staging metadata
//
// FreeCAD itself is not bundled. The adapter is discovered from the
// executable's ancestors, so a packaged app needs no repository checkout.
//
// Usage (from ui/):
//   node packaging/linux/stage-backend.mjs [options]
//
// Options:
//   --skip-build                     reuse backend/target/release/dawn-cad-studio
//   --out <dir>                      stage directory (default packaging/stage/backend)
//   --ui-dist <dir>                  built UI (default ui/dist)
//   --occt-lib-dir <dir>             copy libTK*.so* from this directory
//   --freecad-abi <cp314>            override the detected FreeCAD Python ABI
//   --freecad-site-packages <dir>    pydantic/pydantic_core source directory
//   --require-freecad                fail unless the FreeCAD adapter is vendored
//   --keep-temp                      keep a failed staging directory
//
// The script never downloads anything and never touches a user data directory.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(HERE, '..', '..');
const REPO_ROOT = path.resolve(UI_ROOT, '..');
const BACKEND_ROOT = path.join(REPO_ROOT, 'backend');
const DEFAULT_OUT = path.join(UI_ROOT, 'packaging', 'stage', 'backend');
const DEFAULT_DIST = path.join(UI_ROOT, 'dist');
const ORIGIN_LIB_RPATH = '$ORIGIN/lib';
const ORIGIN_RPATH = '$ORIGIN';
const BINARY_STEM = 'dawn-cad-studio';
const PYTHON_ABIS = ['cp311', 'cp312', 'cp313', 'cp314'];
const EXCLUDED_NAMES = new Set([
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.git',
  'tests',
]);
const EXCLUDED_SUFFIXES = ['.pyc', '.pyo', '.pyd'];

function usage() {
  return [
    'Build and stage the native Dawn CAD backend for the Electron package.',
    '',
    'Usage (from ui/):',
    '  node packaging/linux/stage-backend.mjs [options]',
    '',
    'Options:',
    '  --skip-build                     reuse backend/target/release/dawn-cad-studio',
    '  --out <dir>                      stage directory (default packaging/stage/backend)',
    '  --ui-dist <dir>                  built UI (default ui/dist)',
    '  --occt-lib-dir <dir>             copy libTK*.so* from this directory',
    '  --freecad-abi <cp314>            override the detected FreeCAD Python ABI',
    '  --freecad-site-packages <dir>    pydantic/pydantic_core source directory',
    '  --require-freecad                fail unless the FreeCAD adapter is vendored',
    '  --keep-temp                      keep a failed staging directory',
    '',
    'The script never downloads anything and never touches a user data directory.',
  ].join('\n');
}

function parseArguments(argv) {
  const options = {
    skipBuild: false,
    out: DEFAULT_OUT,
    uiDist: DEFAULT_DIST,
    occtLibDir: null,
    freecadAbi: null,
    freecadSitePackages: null,
    requireFreecad: false,
    keepTemp: false,
    help: false,
  };
  const remaining = [...argv];
  while (remaining.length > 0) {
    const argument = remaining.shift();
    switch (argument) {
      case '--skip-build':
        options.skipBuild = true;
        break;
      case '--out':
        options.out = path.resolve(takeValue(remaining, argument));
        break;
      case '--ui-dist':
        options.uiDist = path.resolve(takeValue(remaining, argument));
        break;
      case '--occt-lib-dir':
        options.occtLibDir = path.resolve(takeValue(remaining, argument));
        break;
      case '--freecad-abi':
        options.freecadAbi = takeValue(remaining, argument);
        break;
      case '--freecad-site-packages':
        options.freecadSitePackages = path.resolve(takeValue(remaining, argument));
        break;
      case '--require-freecad':
        options.requireFreecad = true;
        break;
      case '--keep-temp':
        options.keepTemp = true;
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

function takeValue(remaining, argument) {
  const value = remaining.shift();
  if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
  return value;
}

function run(command, args, { cwd = UI_ROOT, allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: process.env,
  });
  if (result.error) {
    if (allowFailure) return { status: null, stdout: '', stderr: result.error.message };
    throw result.error;
  }
  if (result.status !== 0 && !allowFailure) {
    const detail = `${result.stderr || ''}\n${result.stdout || ''}`.trim().slice(-4000);
    throw new Error(`${command} ${args.join(' ')} exited with ${result.status}:\n${detail}`);
  }
  return result;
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

function listFiles(root) {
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
          // skip broken links
        }
        continue;
      }
      if (entry.isDirectory()) stack.push(next);
      else if (entry.isFile()) files.push(next);
    }
  }
  return files;
}

function treeSha256(root) {
  const hash = crypto.createHash('sha256');
  hash.update('dawn-cad-studio-native-tree\n');
  const files = listFiles(root)
    .map((relative) => relative.split(path.sep).join('/'))
    .sort();
  for (const relative of files) {
    const absolute = path.join(root, ...relative.split('/'));
    hash.update(relative);
    hash.update('\0');
    hash.update(String(fs.statSync(absolute).size));
    hash.update('\0');
    hash.update(sha256File(absolute));
    hash.update('\n');
  }
  return hash.digest('hex');
}

function copyTree(source, destination, { skipNames = EXCLUDED_NAMES } = {}) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`refusing to copy a non-directory or symlink: ${source}`);
  }
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    if (EXCLUDED_SUFFIXES.some((suffix) => entry.name.toLowerCase().endsWith(suffix))) continue;
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyTree(from, to, { skipNames });
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
      fs.chmodSync(to, 0o644);
    }
  }
}

function parseLdd(output) {
  const entries = [];
  const missing = [];
  for (const raw of String(output || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const notFound = /^(\S+)\s+=>\s+not found$/.exec(line);
    if (notFound) {
      missing.push(notFound[1]);
      continue;
    }
    const mapped = /^(\S+)\s+=>\s+(\S+)(?:\s+\(0x[0-9a-fA-F]+\))?$/.exec(line);
    if (mapped) {
      entries.push({ name: mapped[1], path: mapped[2] });
      continue;
    }
    const direct = /^(\/\S+)\s+\(0x[0-9a-fA-F]+\)$/.exec(line);
    if (direct) entries.push({ name: path.basename(direct[1]), path: direct[1] });
  }
  return { entries, missing };
}

function isOcctLibrary(name) {
  return /^libTK[A-Za-z0-9_]*\.so(?:\..*)?$/i.test(name);
}

function isSystemLibraryPath(resolved) {
  const normalized = path.resolve(resolved).split(path.sep).join('/');
  return ['/lib/', '/lib64/', '/usr/lib/', '/usr/lib64/']
    .some((prefix) => normalized.startsWith(prefix));
}

function collectOcctLibraries(binaryPath, explicitDirectory = null) {
  const selected = new Map();
  const missing = new Set();
  const include = (entry) => isOcctLibrary(entry.name) || !isSystemLibraryPath(entry.path);
  if (explicitDirectory) {
    if (!fs.existsSync(explicitDirectory) || !fs.statSync(explicitDirectory).isDirectory()) {
      throw new Error(`--occt-lib-dir is not a directory: ${explicitDirectory}`);
    }
    for (const name of fs.readdirSync(explicitDirectory).sort()) {
      if (!isOcctLibrary(name)) continue;
      const candidate = path.join(explicitDirectory, name);
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) continue;
      selected.set(name, { name, sourcePath: fs.realpathSync(candidate), requiredBy: 'explicit' });
    }
  } else {
    const root = run('ldd', [binaryPath], { allowFailure: true });
    if (root.status !== 0) {
      throw new Error(`ldd could not inspect ${binaryPath}: ${root.stderr || root.status}`);
    }
    const parsed = parseLdd(root.stdout);
    for (const entry of parsed.entries) {
      if (!include(entry)) continue;
      selected.set(entry.name, {
        name: entry.name,
        sourcePath: fs.realpathSync(entry.path),
        requiredBy: 'dawn-cad-studio',
      });
    }
    for (const name of parsed.missing) missing.add(name);

    const queue = [...selected.values()];
    while (queue.length > 0) {
      const current = queue.shift();
      const result = run('ldd', [current.sourcePath], { allowFailure: true });
      if (result.status !== 0) continue;
      const dependencies = parseLdd(result.stdout);
      for (const name of dependencies.missing) missing.add(name);
      for (const dependency of dependencies.entries) {
        if (!include(dependency) || selected.has(dependency.name)) continue;
        const item = {
          name: dependency.name,
          sourcePath: fs.realpathSync(dependency.path),
          requiredBy: current.name,
        };
        selected.set(item.name, item);
        queue.push(item);
      }
    }
  }
  const unresolvedOcct = [...missing].filter(isOcctLibrary);
  if (unresolvedOcct.length > 0) {
    throw new Error(`the OCCT dependency closure is incomplete: ${unresolvedOcct.join(', ')}`);
  }
  if (missing.size > 0) {
    console.warn(`[stage-backend] WARNING: unresolved shared libraries: ${[...missing].join(', ')}`);
  }
  return { libraries: [...selected.values()].sort((left, right) => left.name.localeCompare(right.name)), missing: [...missing] };
}

function stageSharedLibraries(binaryPath, stageDir, explicitDirectory) {
  const collected = collectOcctLibraries(binaryPath, explicitDirectory);
  const libraries = collected.libraries;
  const libDir = path.join(stageDir, 'lib');
  if (libraries.length === 0) {
    console.warn('[stage-backend] WARNING: the binary links no libTK* or non-system libraries; the closure is empty.');
    return { libraries: [], missing: collected.missing, libDir, patchelf: null };
  }
  fs.mkdirSync(libDir, { recursive: true });
  for (const library of libraries) {
    const target = path.join(libDir, library.name);
    fs.copyFileSync(library.sourcePath, target);
    fs.chmodSync(target, 0o755);
  }

  const patchelfVersion = run('patchelf', ['--version'], { allowFailure: true });
  if (patchelfVersion.status !== 0) {
    throw new Error(
      'patchelf is required to relocate the OCCT closure to $ORIGIN/lib; install it and rerun.',
    );
  }
  run('patchelf', ['--set-rpath', ORIGIN_LIB_RPATH, binaryPath]);
  for (const library of libraries) {
    run('patchelf', ['--set-rpath', ORIGIN_RPATH, path.join(libDir, library.name)]);
  }

  const verify = run('patchelf', ['--print-rpath', binaryPath]);
  if (verify.stdout.trim() !== ORIGIN_LIB_RPATH) {
    throw new Error(`the binary RPATH is not ${ORIGIN_LIB_RPATH}: ${verify.stdout.trim()}`);
  }
  const resolution = run('ldd', [binaryPath], { allowFailure: true });
  if (resolution.status !== 0) {
    throw new Error(`the staged binary cannot be inspected: ${resolution.stderr || resolution.status}`);
  }
  const unresolved = String(resolution.stdout || '').split(/\r?\n/).filter((line) => /not found/.test(line));
  if (unresolved.length > 0) {
    throw new Error(`the staged binary has unresolved libraries:\n  ${unresolved.join('\n  ')}`);
  }
  return {
    libraries: libraries.map((library) => ({
      name: library.name,
      bytes: fs.statSync(path.join(libDir, library.name)).size,
      sha256: sha256File(path.join(libDir, library.name)),
    })),
    missing: collected.missing,
    libDir,
    patchelf: String(patchelfVersion.stdout || '').trim() || 'patchelf',
  };
}

function detectFreeCad() {
  for (const name of ['FreeCADCmd', 'freecadcmd']) {
    const result = run(name, ['-c', 'import sys; print(sys.implementation.cache_tag)'], {
      allowFailure: true,
    });
    if (result.status !== 0) continue;
    const match = /cpython-(\d)(\d+)/.exec(String(result.stdout || ''));
    if (!match) continue;
    const abi = `cp${match[1]}${match[2]}`;
    const version = run(name, ['--version'], { allowFailure: true });
    return {
      command: name,
      abi,
      version: String(version.stdout || '').trim().split('\n')[0] || null,
    };
  }
  return null;
}

function sitePackagesForAbi(abi, explicit) {
  if (explicit) return explicit;
  const match = /^cp(\d)(\d+)$/.exec(abi || '');
  if (!match) return null;
  return path.join(REPO_ROOT, '.venv', 'lib', `python${match[1]}.${match[2]}`, 'site-packages');
}

function stageFreeCadAdapter(stageDir, options) {
  const adapterDir = path.join(stageDir, 'adapters', 'freecad');
  const source = path.join(REPO_ROOT, 'adapters', 'freecad');
  copyTree(path.join(source, 'src'), path.join(adapterDir, 'src'));
  copyTree(path.join(source, 'mod'), path.join(adapterDir, 'mod'));
  copyTree(path.join(REPO_ROOT, 'src', 'dawn_cad_agent'), path.join(adapterDir, 'src', 'dawn_cad_agent'));

  const detected = detectFreeCad();
  const abi = options.freecadAbi || process.env.DAWN_CAD_FREECAD_ABI || (detected ? detected.abi : null);
  if (abi && !PYTHON_ABIS.includes(abi)) {
    throw new Error(`unsupported FreeCAD Python ABI ${abi}; expected ${PYTHON_ABIS.join(', ')}`);
  }

  let vendor = { state: 'missing', sitePackages: null, packages: [] };
  if (abi) {
    const sitePackages = sitePackagesForAbi(
      abi,
      options.freecadSitePackages || process.env.DAWN_CAD_FREECAD_SITE_PACKAGES || null,
    );
    if (!sitePackages || !fs.existsSync(sitePackages)) {
      if (options.requireFreecad) {
        throw new Error(
          `the FreeCAD Python dependencies for ${abi} are missing at ${sitePackages || '(unresolved)'}; ` +
          'pass --freecad-site-packages or install them in .venv.',
        );
      }
      console.warn(
        `[stage-backend] WARNING: no FreeCAD Python dependencies for ${abi}; ` +
        'the OpenCascade provider still works, the FreeCAD provider will not.',
      );
    } else {
      const destination = path.join(adapterDir, `site-packages-${abi}`);
      const packages = [
        'pydantic',
        'pydantic_core',
        'typing_inspection',
        'annotated_types',
        'typing_extensions.py',
      ];
      for (const name of packages) {
        const from = path.join(sitePackages, name);
        if (!fs.existsSync(from)) {
          throw new Error(`the FreeCAD dependency ${name} is missing at ${from}`);
        }
        const to = path.join(destination, name);
        if (fs.statSync(from).isDirectory()) {
          copyTree(from, to);
        } else {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(from, to);
          fs.chmodSync(to, 0o644);
        }
      }
      vendor = { state: 'vendored', sitePackages: `site-packages-${abi}`, packages };
    }
  } else if (options.requireFreecad) {
    throw new Error(
      'FreeCAD was required but FreeCADCmd was not found and no --freecad-abi was supplied.',
    );
  } else {
    console.warn(
      '[stage-backend] WARNING: FreeCADCmd was not found; the adapter is staged without ' +
      'ABI-specific Python dependencies. Pass --freecad-abi/--freecad-site-packages for a release.',
    );
  }

  const supportedAbis = vendor.state === 'vendored' ? [abi] : [];
  const manifest = {
    schemaVersion: 2,
    generatedBy: 'ui/packaging/linux/stage-backend.mjs',
    supportedAbis,
    abis: Object.fromEntries(supportedAbis.map((value) => [
      value,
      { abi: value, packages: vendor.packages },
    ])),
    freecad: detected
      ? { detected: true, version: detected.version, abi: detected.abi }
      : { detected: false },
  };
  fs.writeFileSync(path.join(adapterDir, 'vendor.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    path: 'adapters/freecad',
    treeSha256: treeSha256(adapterDir),
    abi: abi ?? null,
    vendor,
    detected,
  };
}

function buildBackend(binaryName) {
  console.log('[stage-backend] building dawn-cad-studio with native-geometry…');
  const result = spawnSync(
    'cargo',
    [
      'build', '--release',
      '-p', 'dawn-cad-studio',
      '--features', 'native-geometry',
      '--manifest-path', path.join(BACKEND_ROOT, 'Cargo.toml'),
    ],
    {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: process.env,
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`cargo build exited with ${result.status}`);
  }
  const targetRoot = process.env.CARGO_TARGET_DIR
    ? path.resolve(process.env.CARGO_TARGET_DIR)
    : path.join(BACKEND_ROOT, 'target');
  return path.join(targetRoot, 'release', binaryName);
}

function stageIsOwned(candidate) {
  const allowed = [
    path.join(UI_ROOT, 'packaging', 'stage'),
    path.join(UI_ROOT, 'packaging', 'release'),
  ];
  return allowed.some((root) => candidate === root || candidate.startsWith(`${root}${path.sep}`));
}

function main(argv) {
  const options = parseArguments(argv);
  if (options.help) {
    console.log(usage());
    return 0;
  }

  const binaryName = process.platform === 'win32' ? 'dawn-cad-studio.exe' : 'dawn-cad-studio';
  if (!fs.existsSync(path.join(options.uiDist, 'index.html'))) {
    throw new Error(`the UI bundle is missing at ${options.uiDist}; run \`npm run build\` in ui/ first.`);
  }

  const out = path.resolve(options.out);
  if (!stageIsOwned(out) && fs.existsSync(out) && fs.readdirSync(out).length > 0) {
    throw new Error(
      `refusing to replace a non-empty directory outside ui/packaging/stage or ui/packaging/release: ${out}`,
    );
  }
  if (out === UI_ROOT || out === REPO_ROOT || out === UI_ROOT || out === path.parse(out).root) {
    throw new Error(`refusing to stage into ${out}`);
  }

  const binarySource = options.skipBuild
    ? path.join(
      process.env.CARGO_TARGET_DIR
        ? path.resolve(process.env.CARGO_TARGET_DIR)
        : path.join(BACKEND_ROOT, 'target'),
      'release',
      binaryName,
    )
    : buildBackend(binaryName);
  if (!fs.existsSync(binarySource)) {
    throw new Error(`the release binary is missing at ${binarySource}`);
  }

  fs.mkdirSync(path.dirname(out), { recursive: true });
  const temporary = `${out}.tmp-${process.pid}-${Date.now()}`;
  fs.rmSync(temporary, { recursive: true, force: true });
  fs.mkdirSync(temporary, { recursive: true });

  try {
    const binaryTarget = path.join(temporary, binaryName);
    fs.copyFileSync(binarySource, binaryTarget);
    fs.chmodSync(binaryTarget, 0o755);

    copyTree(options.uiDist, path.join(temporary, 'ui', 'dist'));
    const staticTreeSha256 = treeSha256(path.join(temporary, 'ui', 'dist'));

    const shared = stageSharedLibraries(binaryTarget, temporary, options.occtLibDir);
    const binarySha256 = sha256File(binaryTarget);
    const adapter = stageFreeCadAdapter(temporary, options);

    const metadata = {
      schemaVersion: 1,
      builtAt: new Date().toISOString(),
      binary: binaryName,
      binarySha256,
      staticRoot: 'ui/dist',
      staticTreeSha256,
      sharedLibraries: shared.libraries,
      sharedLibraryMissing: shared.missing,
      rpath: shared.libraries.length > 0 ? ORIGIN_LIB_RPATH : null,
      patchelf: shared.patchelf,
      freeCadAdapter: {
        path: adapter.path,
        treeSha256: adapter.treeSha256,
        abi: adapter.abi,
        vendor: adapter.vendor,
      },
    };
    fs.writeFileSync(
      path.join(temporary, 'native-build.json'),
      `${JSON.stringify(metadata, null, 2)}\n`,
    );

    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(temporary, out);
    console.log(`[stage-backend] staged ${out}`);
    console.log(`[stage-backend] binary sha256 ${binarySha256}`);
    console.log(`[stage-backend] ${shared.libraries.length} OCCT libraries, RPATH ${metadata.rpath || 'none'}`);
    console.log(
      `[stage-backend] FreeCAD adapter: ${adapter.detected ? adapter.detected.version || 'detected' : 'not detected'}, ` +
      `vendor ${adapter.vendor.state}${adapter.vendor.sitePackages ? ` (${adapter.vendor.sitePackages})` : ''}`,
    );
    return 0;
  } catch (cause) {
    if (!options.keepTemp) fs.rmSync(temporary, { recursive: true, force: true });
    else console.error(`[stage-backend] kept failed stage at ${temporary}`);
    throw cause;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (cause) {
  console.error(`[stage-backend] ${cause instanceof Error ? cause.message : cause}`);
  process.exitCode = 1;
}
