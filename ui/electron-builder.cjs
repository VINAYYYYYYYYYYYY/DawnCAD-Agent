// electron-builder configuration for Dawn CAD (Linux AppImage).
//
// The native backend and the built UI are prepared by
// `packaging/linux/stage-backend.mjs` into `packaging/stage/backend/` and
// copied to `resources/backend/` intact:
//
//   resources/backend/dawn-cad-studio        native runtime
//   resources/backend/ui/dist/           same-origin Vite bundle
//   resources/backend/lib/               OpenCascade shared-library closure
//   resources/backend/adapters/freecad/  adapter sources + vendored Python deps
//   resources/backend/native-build.json  digests and staging metadata
//
// `desktopName` is a package.json field (`dawn-cad-studio.desktop`) and
// `syncDesktopName` keeps the `.desktop` file, Electron's app id and
// `StartupWMClass` aligned for Wayland and X11.
//
// Build with `node packaging/linux/pack.mjs`, never `npm run dist` directly.

'use strict';

module.exports = {
  appId: 'dev.dawncad.studio',
  productName: 'Dawn CAD',
  copyright: 'Dawn CAD Agent contributors',
  asar: true,
  directories: {
    output: 'packaging/release',
    buildResources: 'packaging/icons',
  },
  files: [
    'shell/**/*.cjs',
    '!shell/test/**',
    'package.json',
  ],
  extraResources: [
    {
      from: 'packaging/stage/backend',
      to: 'backend',
    },
  ],
  npmRebuild: false,
  buildDependenciesFromSource: false,
  publish: null,
  linux: {
    target: ['AppImage'],
    category: 'Engineering',
    icon: '512x512.png',
    executableName: 'dawn-cad-studio',
    artifactName: 'dawn-cad-studio-${version}-${arch}.${ext}',
    synopsis: 'Local-first mechanical design agent',
    description:
      'Dawn CAD is a local-first mechanical design agent: chat, a measured 3D ' +
      'result, Builds and an inspectable journal. All computation stays on this machine.',
    syncDesktopName: true,
    desktop: {
      entry: {
        Name: 'Dawn CAD',
        Comment: 'Local-first mechanical design agent',
        Keywords: 'cad;mechanical;design;step;stl',
        StartupWMClass: 'dawn-cad-studio',
      },
    },
  },
  appImage: {
    artifactName: 'dawn-cad-studio-${version}-${arch}.${ext}',
  },
};
