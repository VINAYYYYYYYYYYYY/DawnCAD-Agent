# Dawn CAD desktop shell (`ui/shell/`)

Electron main process + sandboxed preload for the local Dawn CAD backend
(SPEC §10.4 option B). The shell owns the backend lifecycle; the renderer is a
plain web page loaded from the backend's loopback origin.

## Run

```sh
cd ui
npm install                 # adds Electron/electron-builder from package-fragment.json
npm run build               # Vite bundle -> ui/dist
npm run desktop             # builds the UI if missing, then starts Electron
```

`npm run desktop` needs a native backend at
`backend/target/release/dawn-cad-studio` (or `DAWN_CAD_STUDIO_BACKEND=<path>`; a
relative path is resolved from `ui/`, e.g.
`DAWN_CAD_STUDIO_BACKEND=../backend/target/release/dawn-cad-studio`):

```sh
cd backend
cargo build --release -p dawn-cad-studio --features native-geometry
```

## Bridge API

The preload exposes exactly one global, `window.dawncad`:

```ts
interface BackendLogSnapshot {
  text: string;
  bytes: number;
  truncated: boolean;
  maxBytes: number;
}

interface DawnCadBridge {
  getConnection(): Promise<{ baseUrl: string; token: string } | null>;
  getBackendLog(): Promise<BackendLogSnapshot>;
}
```

- `getConnection()` is the frozen contract in `ui/src/api/connection.ts`:
  `{ baseUrl, token }`, loopback only, token 16–128 characters. The token is
  never persisted by the shell.
- `getBackendLog()` is the optional addition for the Logs › Backend log tab
  (SPEC §11 gap 4). It returns the last ≤ 256 KiB of the shell-owned rotating
  log (5 × 1 MiB), already scrubbed of the bearer token and launch nonce.
  There is no path, write, clear or download call.
- Both calls validate the IPC sender: the exact `BrowserWindow`, its main
  frame, and the trusted `http://127.0.0.1:<port>` origin.

`ui/src/api/connection.ts` does not yet declare `getBackendLog`; the
integration owner can add it as an optional member of `DawnCadBridge` (and an
optional `getBackendLog?: () => Promise<BackendLogSnapshot>`), which is exactly
what this preload exposes.

## Security

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`,
  `nodeIntegrationInSubFrames: false`, `webviewTag: false`.
- Navigation and server redirects are allowed only on the exact backend
  origin. `window.open` is denied; `<webview>` attachment is prevented.
- Every permission request/check/device/display-media request is denied.
- The bearer token and launch nonce travel in the child's environment, never
  argv; the readiness probe requires the `x-dawn-cad-launch-nonce` echo.
- The backend log is scrubbed on the way in; startup/crash dialogs receive only
  the scrubbed tail.

## Subscription CLI discovery

A GUI launch does not inherit a login shell's `PATH`. The desktop shell
therefore appends the common user installation directories (`~/.local/bin`,
`~/.npm-global/bin`, `~/.bun/bin`, `~/.volta/bin`, Homebrew, `/usr/local/bin`,
`/usr/bin`) to the backend's `PATH`, keeping any entries the session already
had in their original order. It does not source `.profile`, `.bashrc`, a
shell startup file or any other user code.

The backend repeats that search for each subscription CLI and, when `PATH` is
still thin, also looks in the standard user install directories and the
current version selected by mise (`installs/<tool>/latest` or `global`). A
mise shim or a small `mise x` wrapper is not run when the native executable
behind it can be identified: the shim's own resolution can stall in a private
working directory, while the native binary starts immediately. The selected
mise version comes from `latest`/`global`, never from picking the highest
version directory. An explicit `DAWN_CAD_STUDIO_<NAME>_CLI_PATH` override is used
exactly as given.

The child environment stays sanitized. `HOME`, the `XDG_*` directories,
`CODEX_HOME` and `CLAUDE_CONFIG_DIR` are preserved so the CLI can find its
own login, but no Dawn CAD token, stored API key or data directory is forwarded.

## Logs

The rotating log lives in Electron's `app.getPath('logs')`
(`~/.config/dawn-cad-studio/logs/backend.log` on a typical Linux desktop), with
`backend.log.1` … `backend.log.4` archives. One file is at most 1 MiB.

## Packaging

```sh
bash packaging/linux/build-appimage.sh
```

This stages the release binary, `ui/dist`, the OCCT closure at `$ORIGIN/lib`
and the FreeCAD adapter, then builds `ui/packaging/release/*.AppImage` and runs the
headless smoke. See `packaging/linux/` for the individual steps.

The integration owner must merge `package-fragment.json` from the cell report
into `ui/package.json`: `main`, `desktopName`, the desktop scripts and the
Electron devDependencies.
