// Dawn CAD — Electron browser-process entry point.
//
// `package.json#main` points here. Electron loads this file only when it is
// running the application, so startup must proceed immediately; the window and
// backend wiring live in `main.cjs`.

'use strict';

const { bootstrap } = require('./main.cjs');

bootstrap().catch((cause) => {
  console.error('[dawn-cad-studio] bootstrap failed:', cause);
  try {
    const { app } = require('electron');
    app.exit(1);
  } catch {
    // Electron is not importable; nothing more can be done.
  }
});
