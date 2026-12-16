# Third-Party Notices and License Attribution

Dawn CAD Agent and Dawn CAD Studio are dual-licensed under `MIT OR Apache-2.0` (`Copyright (c) 2026 Dawn CAD Contributors`). Desktop distributions and source builds also link against or integrate with third-party open-source components under their respective licenses.

---

## 1. Open CASCADE Technology (OCCT 7.9.3)

- **License:** `LGPL-2.1-only WITH OCCT-exception-1.0` (GNU Lesser General Public License v2.1 with Open CASCADE Exception 1.0)
- **Full License Text:** [`licenses/LGPL-2.1-OCCT.txt`](licenses/LGPL-2.1-OCCT.txt) (shipped in every desktop installer under `licenses/LGPL-2.1-OCCT.txt`)
- **Upstream Source Code (tag `V7_9_3`):** <https://github.com/Open-Cascade-SAS/OCCT/tree/V7_9_3>
- **Usage:** Dawn CAD links **dynamically** to unmodified Open CASCADE Technology shared libraries (`libTK*.so*` on Linux, `TK*.dll` on Windows, `libTK*.dylib` on macOS) via the C++ FFI shim in `backend/crates/dawn-cad/src/ffi/adapter.cpp`.
- **LGPL-2.1 Relinking & Replacement Notice:** In accordance with LGPL-2.1 Sections 4 and 6, you may replace the bundled Open CASCADE shared libraries with a binary-compatible version built from the upstream `V7_9_3` source code:
  - **Linux AppImage:** Extract with `--appimage-extract` and replace shared libraries in `squashfs-root/resources/backend/lib/`.
  - **Windows:** Replace `TK*.dll` in `<install_dir>\resources\backend\`.
  - **macOS:** Replace `libTK*.dylib` in `Dawn CAD.app/Contents/Resources/backend/lib/` (re-signing locally if required by macOS Gatekeeper).

---

## 2. FreeCAD (Optional External CAD Provider)

- **License:** `LGPL-2.0-or-later`
- **Upstream Project:** <https://www.freecad.org/> / <https://github.com/FreeCAD/FreeCAD>
- **Usage:** FreeCAD is **never bundled** with Dawn CAD. When the user selects the `freecad` CAD engine, Dawn CAD invokes the user's own installed `FreeCADCmd` or `freecad` executable in a separate subprocess using the adapter scripts in `adapters/freecad/`. FreeCAD remains governed by its own LGPL license.

---

## 3. Desktop Shell & Bundled Runtime (Electron / Chromium / Node.js)

- **Electron:** `MIT` (<https://github.com/electron/electron>)
- **Chromium, V8, Skia, Angle, BoringSSL, ICU, zlib, and bundled codecs (including FFmpeg components):** `BSD-3-Clause`, `MIT`, `Apache-2.0`, `ISC`, and `LGPL-2.1-or-later` (exact Electron/Chromium license files are bundled inside packaged Electron distributions).
- **Node.js:** `MIT` (<https://github.com/nodejs/node>)

---

## 4. Bundled Fonts

- **Inter (`@fontsource-variable/inter`):** `SIL Open Font License 1.1` (OFL-1.1) — The Inter Project Authors
- **IBM Plex Mono (`@fontsource/ibm-plex-mono`):** `SIL Open Font License 1.1` (OFL-1.1) — IBM Corp.

---

## 5. Runtime Dependency Inventories

### Rust Backend Crates (`backend/Cargo.lock`)
Key direct crates linked into `dawn-cad-studio`: `axum`, `hyper`, `hyper-util`, `http`, `http-body-util`, `tower`, `tokio`, `rusqlite` (bundles SQLite — Public Domain), `serde`, `serde_json`, `rustls`, `tokio-rustls`, `webpki-roots`, `ring`, `sha2`, `hmac`, `subtle`, `base64`, `hex`, `uuid`, and `clap`.

Inspect the complete transitive Rust license inventory from source:
```bash
cargo metadata --manifest-path backend/Cargo.toml --format-version 1
```

### Frontend UI Packages (`ui/package-lock.json`)
Key direct runtime packages bundled in `ui/dist/`: `react`, `react-dom`, `three`, `@radix-ui/react-*`, `@base-ui/react`, `@tanstack/react-query`, `zustand`, `lucide-react`, `cmdk`, `sonner`, `vaul`, and `@number-flow/react`.

Inspect the complete transitive npm inventory from source:
```bash
cd ui && npm ls --all
```

### Python Reference & Adapters (`pyproject.toml`, `adapters/*/pyproject.toml`)
- `fastapi`, `pydantic`, `uvicorn` — `MIT`
- `cadquery-ocp` (development/parity oracle only, never bundled in desktop installers) — `Apache-2.0` (wrapping OCCT under `LGPL-2.1-only WITH OCCT-exception-1.0`)

---

## 6. Trademarks & No Affiliation

All third-party product names, logos, and brands — including Open CASCADE, FreeCAD, Solid Edge, Siemens, SOLIDWORKS, AutoCAD, Fusion 360, OpenSCAD, Electron, Chromium, OpenAI, Anthropic, Google, DeepSeek, Amazon Web Services, Microsoft, Apple, Windows, macOS, and Linux — belong to their respective owners. Their mention does not imply affiliation or endorsement.
