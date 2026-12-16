# Changelog

All notable changes to Dawn CAD Agent and Dawn CAD Studio are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Persistent desktop state (`studio-state.sqlite3`):** Conversations, messages, drafts, and UI preferences now persist in backend SQLite across ephemeral loopback port restarts, with automatic one-time migration from legacy browser `IndexedDB` / `localStorage`.
- **OS Keychain credential vault:** Native integration with Linux `secret-tool`, macOS Keychain (`/usr/bin/security`), and Windows DPAPI (`DAWN_CAD_STUDIO_CREDENTIAL_STORE=auto` in desktop launches) with automatic migration from legacy plaintext keys in `studio-settings.json`.
- **Storage accounting & safe artifact pruning:** New `GET /api/studio/storage` and `POST /api/studio/storage/prune` routes plus Settings -> Data & privacy UI to preview and reclaim old binary build artifacts (`step`, `fcstd`, `stl`) while keeping the hash-chained journal, active workspaces, pinned designs, and `script` JSON artifacts intact.
- **Live SSE streaming for chat turns:** Opt-in `Accept: text/event-stream` streaming on `POST /api/studio/chat` with live prose deltas, reasoning chunks, and build stage updates, plus immediate backend cancellation on client disconnect.
- **Native OpenCascade `helix`, `coil`, and interruptible builds:** Added `helix` external thread and `coil` helical spring support in both native OCCT (`dawn-cad`) and Python OCP (`compile_ocp.py`), verified by the OCP differential oracle, and wired `Message_ProgressIndicator::UserBreak()` into OCCT booleans, meshing, and pipe-shell sweeps.
- **Cross-platform packaging, release workflow, and manual update checker:** Added `.github/workflows/release.yml` (Linux AppImage, Windows NSIS/MSI, macOS DMG/ZIP with optional signing/notarization and `SHA256SUMS.txt`), cross-platform `ui/packaging/stage-backend.mjs`, `ui/packaging/mac/entitlements.mac.plist`, UI & Windows checks in `.github/workflows/studio.yml`, and opt-in manual GitHub Release checker (`ui/shell/updater.cjs`).
- **Legal & safety release hygiene:** Dual-licensed repository under `MIT OR Apache-2.0` (`LICENSE-MIT`, `LICENSE-APACHE`), added `NOTICE`, `THIRD_PARTY_NOTICES.md`, verbatim `licenses/LGPL-2.1-OCCT.txt`, `DISCLAIMER.md`, `PRIVACY.md`, `SECURITY.md`, `CONTRIBUTING.md`, one-time first-run Engineering Safety Acknowledgement before first CAD build, and remote-egress confidential/ITAR warning.

### Fixed
- Desktop restarts no longer lose conversation history or UI preferences when Electron binds a fresh ephemeral loopback port.

## [0.1.0] - 2026-11-12

### Added
- Initial Rust-native `dawn-cad-studio` HTTP service with linked OpenCascade 7.9.3 (`dawn-cad`), hash-chained SQLite session journal (`dawn-cad-studio-journal`), FreeCAD and Solid Edge adapters, reviewable workspaces, and Electron + React 19 desktop application.
