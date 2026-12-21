// electron-builder configuration for Dawn CAD (Linux, Windows and macOS).
//
// The native backend and the built UI are prepared by
// `packaging/stage-backend.mjs` into `packaging/stage/backend/` and copied to
// `resources/backend/` intact:
//
//   resources/backend/dawn-cad-studio[.exe]  native runtime
//   resources/backend/ui/dist/              same-origin Vite bundle
//   resources/backend/lib/                  OpenCascade shared-library closure
//                                            (adjacent DLLs on Windows)
//   resources/backend/adapters/freecad/     adapter sources + vendored Python deps
//   resources/backend/native-build.json     digests and staging metadata
//
// `desktopName` is a package.json field (`dawn-cad-studio.desktop`) and
// `syncDesktopName` keeps the `.desktop` file, Electron's app id and
// `StartupWMClass` aligned for Wayland and X11.
//
// Build with `node packaging/linux/pack.mjs <target>`, never `npm run dist`
// directly; packaging stays local and never uploads from electron-builder.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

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

/**
 * Root legal documents to ship under `licenses/`.
 *
 * Only files that exist are included: a local build must not fail just because
 * a legal document is not present in the checkout. The paths are relative to
 * the `ui/` project directory so electron-builder finds them from both local
 * and CI builds.
 */
function existingLegalDocuments() {
  const repoRoot = path.resolve(__dirname, '..');
  return LEGAL_DOCUMENTS
    .filter(({ source }) => {
      try {
        return fs.statSync(path.join(repoRoot, source)).isFile();
      } catch {
        return false;
      }
    })
    .map(({ source, target }) => ({
      from: `../${source}`,
      to: target,
    }));
}

const isDevChannel = process.env.DAWN_CAD_CHANNEL === 'dev';
const PRODUCT_NAME = isDevChannel ? 'Dawn CAD (dev)' : 'Dawn CAD';
const APP_ID = isDevChannel ? 'dev.dawncad.studio.dev' : 'dev.dawncad.studio';
const EXECUTABLE_NAME = isDevChannel ? 'dawn-cad-dev' : 'dawn-cad-studio';
const ARTIFACT_NAME = isDevChannel ? 'Dawn CAD (dev).${ext}' : 'Dawn CAD.${ext}';

module.exports = {
  appId: APP_ID,
  productName: PRODUCT_NAME,
  ...(isDevChannel
    ? {
        extraMetadata: {
          name: 'dawn-cad-studio-dev',
          productName: PRODUCT_NAME,
          desktopName: 'dawn-cad-dev.desktop',
        },
      }
    : {}),
  copyright: 'Copyright (c) 2026 Dawn CAD Contributors',
  asar: true,
  directories: {
    output: 'packaging/release',
    buildResources: 'packaging/icons',
  },
  // The Electron shell only imports Node built-ins, `electron`, and local
  // `./*.cjs` modules; Vite already bundles every frontend dependency into
  // `resources/backend/ui/dist/`. Excluding `node_modules` keeps `app.asar`
  // tiny instead of duplicating ~64 MB of web packages.
  files: [
    'shell/**/*.cjs',
    '!shell/test/**',
    '!node_modules/**',
    'package.json',
  ],
  extraResources: [
    {
      from: 'packaging/stage/backend',
      to: 'backend',
    },
  ],
  extraFiles: existingLegalDocuments(),
  npmRebuild: false,
  buildDependenciesFromSource: false,
  publish:
    process.env.DAWN_CAD_PUBLISH === '1'
      ? {
          provider: 'github',
          owner: 'VINAYYYYYYYYYYYY',
          repo: 'DawnCAD-Agent',
          releaseType: 'draft',
        }
      : null,
  linux: {
    target: ['AppImage'],
    category: 'Engineering',
    icon: '512x512.png',
    executableName: EXECUTABLE_NAME,
    artifactName: ARTIFACT_NAME,
    synopsis: 'Local-first mechanical design agent',
    description:
      'Dawn CAD is a local-first mechanical design agent: chat, a measured 3D ' +
      'result, Builds and an inspectable journal. All computation stays on this machine.',
    syncDesktopName: true,
    desktop: {
      entry: {
        Name: PRODUCT_NAME,
        Comment: 'Local-first mechanical design agent',
        Keywords: 'cad;mechanical;design;step;stl',
        StartupWMClass: EXECUTABLE_NAME,
      },
    },
  },
  appImage: {
    artifactName: ARTIFACT_NAME,
  },
  win: {
    target: ['nsis', 'msi'],
    artifactName: ARTIFACT_NAME,
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
  },
  mac: {
    category: 'public.app-category.developer-tools',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'packaging/mac/entitlements.mac.plist',
    entitlementsInherit: 'packaging/mac/entitlements.mac.plist',
    target: ['dmg', 'zip'],
    artifactName: ARTIFACT_NAME,
  },
  dmg: {
    artifactName: ARTIFACT_NAME,
  },
};
