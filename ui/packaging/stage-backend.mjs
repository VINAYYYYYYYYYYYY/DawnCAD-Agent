#!/usr/bin/env node
// Stage the native Dawn CAD backend for the Electron package on Linux, Windows
// and macOS.
//
// Output (default `ui/packaging/stage/backend/`):
//
//   dawn-cad-studio[.exe]        release binary built with `native-geometry`
//   ui/dist/                     the Vite bundle the backend serves
//   lib/                         OpenCascade shared libraries on Linux and macOS
//                                (on Windows the TK*.dll files sit beside the exe)
//   adapters/freecad/            the FreeCAD adapter and its vendored Python deps
//   native-build.json            digests and staging metadata
//
// Linux delegates to the existing `packaging/linux/stage-backend.mjs` so the
// `libTK*.so*` + `patchelf` `$ORIGIN/lib` relocation path stays in one place.
// Windows stages the OCCT `TK*.dll` closure next to `dawn-cad-studio.exe` so
// the Windows loader finds it automatically. macOS stages `libTK*.dylib` into
// `lib/` and rewrites install names and rpaths with `install_name_tool`.
//
// Usage (from ui/):
//   node packaging/stage-backend.mjs [options]
//
// Options:
//   --platform <linux|win32|darwin>  target platform (default process.platform)
//   --skip-build                     reuse backend/target/release/dawn-cad-studio
//   --out <dir>                      stage directory (default packaging/stage/backend)
//   --ui-dist <dir>                  built UI (default ui/dist)
//   --occt-lib-dir <dir>             copy OCCT libraries from this directory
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
const UI_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(UI_ROOT, '..');
const BACKEND_ROOT = path.join(REPO_ROOT, 'backend');
const LINUX_STAGE_SCRIPT = path.join(HERE, 'linux', 'stage-backend.mjs');
const DEFAULT_OUT = path.join(UI_ROOT, 'packaging', 'stage', 'backend');
const DEFAULT_DIST = path.join(UI_ROOT, 'dist');
const BINARY_STEM = 'dawn-cad-studio';
const PLATFORMS = new Set(['linux', 'win32', 'darwin']);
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
    'Stage the native Dawn CAD backend for the Electron package.',
    '',
    'Usage (from ui/):',
    '  node packaging/stage-backend.mjs [options]',
    '',
    'Options:',
    '  --platform <linux|win32|darwin>  target platform (default process.platform)',
    '  --skip-build                     reuse backend/target/release/dawn-cad-studio',
    '  --out <dir>                      stage directory (default packaging/stage/backend)',
    '  --ui-dist <dir>                  built UI (default ui/dist)',
    '  --occt-lib-dir <dir>             copy OCCT libraries from this directory',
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
    platform: process.platform,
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
      case '--platform':
        options.platform = takeValue(remaining, argument);
        if (!PLATFORMS.has(options.platform)) {
          throw new Error(`unsupported platform ${options.platform}; expected linux, win32 or darwin`);
        }
        break;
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
  if (!PLATFORMS.has(options.platform)) {
    throw new Error(`unsupported platform ${options.platform}; expected linux, win32 or darwin`);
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

function isOcctWindowsDll(name) {
  return /^TK[A-Za-z0-9_]*\.dll$/i.test(name);
}

function isOcctMacLibrary(name) {
  return /^libTK[A-Za-z0-9_]*(?:\.\d+)*\.dylib$/i.test(name);
}

function occtSearchRoots(platform) {
  const roots = [];
  const addRoot = (value) => {
    if (!value) return;
    const resolved = path.resolve(value);
    if (!roots.includes(resolved)) roots.push(resolved);
  };
  for (const name of ['OCCT_ROOT', 'DAWN_CAD_OCCT_ROOT']) addRoot(process.env[name]);
  const vcpkgRoot = process.env.VCPKG_ROOT || process.env.VCPKG_INSTALLATION_ROOT;
  if (vcpkgRoot) {
    const triplet = process.env.VCPKG_TARGET_TRIPLET
      || (platform === 'win32' ? 'x64-windows' : platform === 'darwin' ? 'arm64-osx' : 'x64-linux');
    addRoot(path.join(path.resolve(vcpkgRoot), 'installed', triplet));
  }
  return roots;
}

function occtCandidateDirectories(platform) {
  const candidates = [];
  const addCandidate = (value) => {
    if (!value) return;
    const resolved = path.resolve(value);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };
  for (const name of ['DAWN_CAD_OCCT_LIB_DIR', 'OCCT_LIB_DIR']) addCandidate(process.env[name]);
  for (const root of occtSearchRoots(platform)) {
    if (platform === 'win32') {
      addCandidate(path.join(root, 'win64', 'vc14', 'bin'));
      addCandidate(path.join(root, 'bin'));
      addCandidate(path.join(root, 'win64', 'vc14', 'lib'));
      addCandidate(path.join(root, 'lib'));
    } else {
      addCandidate(path.join(root, 'lib'));
      addCandidate(path.join(root, 'lib64'));
    }
  }
  return candidates;
}

function findOcctDirectory(root, predicate, maxDepth = 6) {
  const stack = [{ directory: root, depth: 0 }];
  while (stack.length > 0) {
    const { directory, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    if (entries.some((entry) => (entry.isFile() || entry.isSymbolicLink()) && predicate(entry.name))) {
      return directory;
    }
    if (depth >= maxDepth) continue;
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        stack.push({ directory: path.join(directory, entry.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

function discoverOcctDirectory(platform, explicit, predicate, label) {
  if (explicit) {
    if (!fs.existsSync(explicit) || !fs.statSync(explicit).isDirectory()) {
      throw new Error(`--occt-lib-dir is not a directory: ${explicit}`);
    }
    return explicit;
  }
  for (const candidate of occtCandidateDirectories(platform)) {
    if (!fs.existsSync(candidate)) continue;
    let stat;
    try {
      stat = fs.statSync(candidate);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    let names;
    try {
      names = fs.readdirSync(candidate);
    } catch {
      continue;
    }
    if (names.some((name) => predicate(name))) return candidate;
  }
  for (const root of occtSearchRoots(platform)) {
    if (!fs.existsSync(root)) continue;
    let stat;
    try {
      stat = fs.statSync(root);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    const found = findOcctDirectory(root, predicate);
    if (found) return found;
  }
  throw new Error(`could not locate OCCT ${label} libraries; pass --occt-lib-dir or set OCCT_ROOT.`);
}

function stageWindowsLibraries(binaryPath, stageDir, options) {
  const directory = discoverOcctDirectory('win32', options.occtLibDir, isOcctWindowsDll, 'DLL');
  const names = fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && isOcctWindowsDll(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!names.some((name) => name.toLowerCase() === 'tkernel.dll')) {
    throw new Error(`the OCCT DLL directory ${directory} does not contain TKernel.dll`);
  }
  const libraries = [];
  for (const name of names) {
    const source = path.join(directory, name);
    let stat;
    try {
      stat = fs.statSync(source);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const target = path.join(stageDir, name);
    fs.copyFileSync(source, target);
    libraries.push({
      name,
      bytes: fs.statSync(target).size,
      sha256: sha256File(target),
    });
  }
  console.log(
    `[stage-backend] staged ${libraries.length} OCCT DLLs beside ${path.basename(binaryPath)} ` +
    `from ${directory}`,
  );
  return { libraries, missing: [], rpath: null, patchelf: null };
}

function parseOtoolLibraries(output) {
  const libraries = [];
  for (const raw of String(output || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(.+?)\s+\(compatibility version/.exec(line);
    if (match) libraries.push(match[1]);
  }
  return libraries;
}

function parseOtoolRpaths(output) {
  const rpaths = [];
  const lines = String(output || '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() !== 'cmd LC_RPATH') continue;
    for (let look = index + 1; look < Math.min(lines.length, index + 8); look += 1) {
      const match = /^\s*path\s+(.+?)\s+\(offset\s+\d+\)/.exec(lines[look]);
      if (match) {
        rpaths.push(match[1]);
        break;
      }
    }
  }
  return rpaths;
}

function stageMacLibraries(binaryPath, stageDir, options) {
  const directory = discoverOcctDirectory('darwin', options.occtLibDir, isOcctMacLibrary, 'dylib');
  const names = fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && isOcctMacLibrary(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!names.some((name) => name.toLowerCase().startsWith('libtkernel'))) {
    throw new Error(`the OCCT library directory ${directory} does not contain libTKernel*.dylib`);
  }

  const libDir = path.join(stageDir, 'lib');
  fs.mkdirSync(libDir, { recursive: true });
  const staged = new Map();
  for (const name of names) {
    const source = path.join(directory, name);
    let stat;
    try {
      stat = fs.statSync(source);
    } catch (cause) {
      throw new Error(`cannot read OCCT library ${source}: ${cause.message}`);
    }
    if (!stat.isFile()) continue;
    const target = path.join(libDir, name);
    fs.copyFileSync(source, target);
    fs.chmodSync(target, 0o755);
    staged.set(name, target);
  }
  const stagedNames = new Set(staged.keys());

  const otoolProbe = run('otool', ['-L', binaryPath], { allowFailure: true });
  if (otoolProbe.status !== 0) {
    throw new Error(
      'otool is required to relocate the OCCT dylibs; run this on macOS with the Xcode command line tools.',
    );
  }

  const rewriteDependencies = (filePath) => {
    const dependencies = parseOtoolLibraries(run('otool', ['-L', filePath]).stdout);
    for (const dependency of dependencies) {
      if (dependency.startsWith('@')) continue;
      const base = path.posix.basename(dependency);
      if (!stagedNames.has(base)) {
        if (isOcctMacLibrary(base)) {
          throw new Error(
            `the staged OCCT closure is missing ${base} (needed by ${path.basename(filePath)})`,
          );
        }
        continue;
      }
      const replacement = `@rpath/${base}`;
      if (dependency === replacement) continue;
      run('install_name_tool', ['-change', dependency, replacement, filePath]);
    }
  };

  const ensureRpath = (filePath, rpath) => {
    const existing = parseOtoolRpaths(run('otool', ['-l', filePath]).stdout);
    if (existing.includes(rpath)) return;
    run('install_name_tool', ['-add_rpath', rpath, filePath]);
  };

  rewriteDependencies(binaryPath);
  ensureRpath(binaryPath, '@executable_path/lib');
  for (const name of [...staged.keys()].sort()) {
    const target = staged.get(name);
    run('install_name_tool', ['-id', `@rpath/${name}`, target]);
    rewriteDependencies(target);
    ensureRpath(target, '@loader_path');
    // Modifying Mach-O load commands invalidates existing signatures; Apple
    // Silicon kills binaries with invalid signatures unless re-signed ad-hoc.
    run('codesign', ['--force', '--sign', '-', target], { allowFailure: true });
  }
  run('codesign', ['--force', '--sign', '-', binaryPath], { allowFailure: true });

  const binaryDependencies = parseOtoolLibraries(run('otool', ['-L', binaryPath]).stdout);
  for (const dependency of binaryDependencies) {
    const base = path.posix.basename(dependency);
    if (stagedNames.has(base) && dependency !== `@rpath/${base}`) {
      throw new Error(`the staged binary still references ${dependency}`);
    }
  }
  if (!parseOtoolRpaths(run('otool', ['-l', binaryPath]).stdout).includes('@executable_path/lib')) {
    throw new Error('the staged binary is missing the @executable_path/lib rpath');
  }
  for (const [name, target] of staged) {
    const dependencies = parseOtoolLibraries(run('otool', ['-L', target]).stdout);
    for (const dependency of dependencies) {
      const base = path.posix.basename(dependency);
      if (stagedNames.has(base) && dependency !== `@rpath/${base}`) {
        throw new Error(`the staged library ${name} still references ${dependency}`);
      }
    }
    if (!parseOtoolRpaths(run('otool', ['-l', target]).stdout).includes('@loader_path')) {
      throw new Error(`the staged library ${name} is missing the @loader_path rpath`);
    }
  }

  const libraries = [...staged.keys()].sort().map((name) => {
    const target = staged.get(name);
    return {
      name,
      bytes: fs.statSync(target).size,
      sha256: sha256File(target),
    };
  });
  console.log(
    `[stage-backend] staged ${libraries.length} OCCT dylibs in lib/ with @executable_path/lib and @loader_path`,
  );
  return { libraries, missing: [], rpath: '@executable_path/lib', patchelf: null };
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

function sitePackagesForAbi(abi, explicit, platform) {
  if (explicit) return explicit;
  const match = /^cp(\d)(\d+)$/.exec(abi || '');
  if (!match) return null;
  if (platform === 'win32') {
    return path.join(REPO_ROOT, '.venv', 'Lib', 'site-packages');
  }
  return path.join(REPO_ROOT, '.venv', 'lib', `python${match[1]}.${match[2]}`, 'site-packages');
}

function stageFreeCadAdapter(stageDir, options, platform) {
  const adapterSource = path.join(REPO_ROOT, 'adapters', 'freecad');
  const adapterDir = path.join(stageDir, 'adapters', 'freecad');
  if (!fs.existsSync(path.join(adapterSource, 'src'))) {
    if (options.requireFreecad) {
      throw new Error(`the FreeCAD adapter sources are missing at ${adapterSource}`);
    }
    console.warn(
      '[stage-backend] WARNING: FreeCAD adapter sources are absent; the OpenCascade provider still works.',
    );
    return null;
  }

  copyTree(path.join(adapterSource, 'src'), path.join(adapterDir, 'src'));
  if (fs.existsSync(path.join(adapterSource, 'mod'))) {
    copyTree(path.join(adapterSource, 'mod'), path.join(adapterDir, 'mod'));
  }
  const sharedPython = path.join(REPO_ROOT, 'src', 'dawn_cad_agent');
  if (fs.existsSync(sharedPython)) {
    copyTree(sharedPython, path.join(adapterDir, 'src', 'dawn_cad_agent'));
  }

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
      platform,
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
    generatedBy: 'ui/packaging/stage-backend.mjs',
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
      'build', '--release', '--locked',
      '-p', BINARY_STEM,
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

function delegateLinux(options) {
  const args = [LINUX_STAGE_SCRIPT];
  if (options.skipBuild) args.push('--skip-build');
  args.push('--out', options.out);
  args.push('--ui-dist', options.uiDist);
  if (options.occtLibDir) args.push('--occt-lib-dir', options.occtLibDir);
  if (options.freecadAbi) args.push('--freecad-abi', options.freecadAbi);
  if (options.freecadSitePackages) args.push('--freecad-site-packages', options.freecadSitePackages);
  if (options.requireFreecad) args.push('--require-freecad');
  if (options.keepTemp) args.push('--keep-temp');
  const result = spawnSync(process.execPath, args, {
    cwd: UI_ROOT,
    stdio: 'inherit',
    env: process.env,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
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
  if (options.platform === 'linux') {
    if (process.platform !== 'linux') {
      throw new Error(`--platform linux must run on a Linux host (this host is ${process.platform})`);
    }
    return delegateLinux(options);
  }

  const binaryName = options.platform === 'win32' ? `${BINARY_STEM}.exe` : BINARY_STEM;
  if (!fs.existsSync(path.join(options.uiDist, 'index.html'))) {
    throw new Error(`the UI bundle is missing at ${options.uiDist}; run \`npm run build\` in ui/ first.`);
  }

  const out = path.resolve(options.out);
  if (!stageIsOwned(out) && fs.existsSync(out) && fs.readdirSync(out).length > 0) {
    throw new Error(
      `refusing to replace a non-empty directory outside ui/packaging/stage or ui/packaging/release: ${out}`,
    );
  }
  if (out === UI_ROOT || out === REPO_ROOT || out === path.parse(out).root) {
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
    if (options.platform !== 'win32') fs.chmodSync(binaryTarget, 0o755);

    copyTree(options.uiDist, path.join(temporary, 'ui', 'dist'));
    const staticTreeSha256 = treeSha256(path.join(temporary, 'ui', 'dist'));

    const shared = options.platform === 'win32'
      ? stageWindowsLibraries(binaryTarget, temporary, options)
      : stageMacLibraries(binaryTarget, temporary, options);
    const binarySha256 = sha256File(binaryTarget);
    const adapter = stageFreeCadAdapter(temporary, options, options.platform);

    const metadata = {
      schemaVersion: 1,
      builtAt: new Date().toISOString(),
      platform: options.platform,
      binary: binaryName,
      binarySha256,
      staticRoot: 'ui/dist',
      staticTreeSha256,
      sharedLibraries: shared.libraries,
      sharedLibraryMissing: shared.missing,
      rpath: shared.rpath ?? null,
      patchelf: shared.patchelf ?? null,
      freeCadAdapter: adapter,
    };
    fs.writeFileSync(
      path.join(temporary, 'native-build.json'),
      `${JSON.stringify(metadata, null, 2)}\n`,
    );

    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(temporary, out);
    console.log(`[stage-backend] staged ${out}`);
    console.log(`[stage-backend] binary sha256 ${binarySha256}`);
    console.log(
      `[stage-backend] ${shared.libraries.length} OCCT libraries, rpath ${metadata.rpath || 'adjacent/none'}`,
    );
    console.log(
      '[stage-backend] FreeCAD adapter: ' +
      (adapter
        ? `${adapter.detected ? adapter.detected.version || 'detected' : 'not detected'}, ` +
          `vendor ${adapter.vendor.state}${adapter.vendor.sitePackages ? ` (${adapter.vendor.sitePackages})` : ''}`
        : 'not staged'),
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
