#!/usr/bin/env bash
# Build the Linux AppImage for Dawn CAD.
#
# Pipeline:
#   Vite UI -> native dawn-cad-studio release (native-geometry) -> OCCT/FreeCAD
#   stage -> Tauri v2 AppImage -> headless smoke test.
#
# Default runtime is the Tauri v2 shell (`packaging/linux/pack-tauri.mjs`).
# Pass `--electron` to use the legacy electron-builder packager.
#
# It never publishes, never uses sudo and never reads a user data directory.
#
# Run from anywhere:
#   ui/packaging/linux/build-appimage.sh
#   ui/packaging/linux/build-appimage.sh --no-smoke
#   ui/packaging/linux/build-appimage.sh --skip-ui-build --skip-backend-build
#   ui/packaging/linux/build-appimage.sh --electron
#
# Environment:
#   RUSTUP_HOME / CARGO_HOME   Rust toolchain locations (inherited)
#   CARGO_TARGET_DIR           optional cargo target directory
#   DAWN_CAD_OCCT_LIB_DIR          optional explicit OCCT lib directory
#   DAWN_CAD_FREECAD_ABI           optional FreeCAD Python ABI (default: probe FreeCADCmd)
#   DAWN_CAD_FREECAD_SITE_PACKAGES optional pydantic/pydantic_core source directory
#   DAWN_CAD_REQUIRE_FREECAD=1     fail unless the FreeCAD adapter is vendored
#
# The build uses `ui/packaging/release/` and `/tmp`; at least 3 GB free in /tmp is
# required so a half-written AppImage never fills the tmpfs.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
UI_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
RUN_SMOKE=1
BUILD_UI=1
BUILD_BACKEND=1
KEEP=0
DEV_CHANNEL=0
RUNTIME="tauri"

for argument in "$@"; do
  case "$argument" in
    --dev) DEV_CHANNEL=1 ;;
    --no-smoke) RUN_SMOKE=0 ;;
    --skip-ui-build) BUILD_UI=0 ;;
    --skip-backend-build) BUILD_BACKEND=0 ;;
    --keep) KEEP=1 ;;
    --tauri) RUNTIME="tauri" ;;
    --electron) RUNTIME="electron" ;;
    -h|--help)
      awk 'NR > 1 && /^$/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "[build-appimage] unknown argument: $argument" >&2
      exit 2
      ;;
  esac
done

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "[build-appimage] missing required command: $1" >&2
    exit 1
  fi
}

require_command node
require_command npm
require_command cargo
require_command rustc
require_command ldd
require_command patchelf
require_command sha256sum

AVAILABLE_KB="$(df -Pk /tmp | awk 'NR == 2 { print $4 }')"
if [[ -z "${AVAILABLE_KB}" || "${AVAILABLE_KB}" -lt $((3 * 1024 * 1024)) ]]; then
  echo "[build-appimage] /tmp has less than 3 GB free (${AVAILABLE_KB:-unknown} KiB); refusing to build." >&2
  echo "[build-appimage] Free space or point TMPDIR at a larger filesystem, then rerun." >&2
  exit 1
fi

cd "$UI_ROOT"

if [[ "$DEV_CHANNEL" == "1" ]]; then
  export DAWN_CAD_CHANNEL=dev
  export VITE_APP_CHANNEL=dev
  echo "[build-appimage] channel: dev (Dawn CAD (dev))"
fi

if [[ "$BUILD_UI" == "1" ]]; then
  echo "[build-appimage] Vite UI"
  npm run build
fi

if [[ ! -f "$UI_ROOT/dist/index.html" ]]; then
  echo "[build-appimage] ui/dist/index.html is missing; run npm run build." >&2
  exit 1
fi

NATIVE_ARGS=()
if [[ "$BUILD_BACKEND" == "0" ]]; then
  NATIVE_ARGS+=(--skip-build)
fi
if [[ -n "${DAWN_CAD_OCCT_LIB_DIR:-}" ]]; then
  NATIVE_ARGS+=(--occt-lib-dir "$DAWN_CAD_OCCT_LIB_DIR")
fi
if [[ -n "${DAWN_CAD_FREECAD_ABI:-}" ]]; then
  NATIVE_ARGS+=(--freecad-abi "$DAWN_CAD_FREECAD_ABI")
fi
if [[ -n "${DAWN_CAD_FREECAD_SITE_PACKAGES:-}" ]]; then
  NATIVE_ARGS+=(--freecad-site-packages "$DAWN_CAD_FREECAD_SITE_PACKAGES")
fi
if [[ "${DAWN_CAD_REQUIRE_FREECAD:-0}" == "1" ]]; then
  NATIVE_ARGS+=(--require-freecad)
fi
if [[ "$KEEP" == "1" ]]; then
  NATIVE_ARGS+=(--keep-temp)
fi

echo "[build-appimage] native backend stage (OCCT closure + FreeCAD adapter)"
node packaging/linux/stage-backend.mjs "${NATIVE_ARGS[@]}"

if [[ "$RUNTIME" == "electron" ]]; then
  echo "[build-appimage] electron-builder AppImage (legacy --electron)"
  node packaging/linux/pack.mjs --linux AppImage --x64
else
  echo "[build-appimage] Tauri v2 AppImage"
  node packaging/linux/pack-tauri.mjs
fi

APPIMAGE="$(
  find "$UI_ROOT/packaging/release" -maxdepth 1 -type f -name '*.AppImage' -printf '%T@ %p\n' \
    | sort -nr \
    | head -n 1 \
    | cut -d' ' -f2-
)"
if [[ -z "$APPIMAGE" || ! -f "$APPIMAGE" ]]; then
  echo "[build-appimage] the packager did not produce an AppImage under ui/packaging/release" >&2
  exit 1
fi

echo "[build-appimage] AppImage: $APPIMAGE"
echo "[build-appimage] size: $(stat -c '%s' "$APPIMAGE") bytes"
echo "[build-appimage] sha256: $(sha256sum "$APPIMAGE" | cut -d' ' -f1)"

if [[ "$RUN_SMOKE" == "1" ]]; then
  echo "[build-appimage] headless smoke (extraction path; no X server)"
  SMOKE_ARGS=(--appimage "$APPIMAGE")
  if [[ "${DAWN_CAD_REQUIRE_FREECAD:-0}" == "1" ]]; then
    SMOKE_ARGS+=(--require-freecad)
  fi
  node "$SCRIPT_DIR/smoke-appimage.mjs" "${SMOKE_ARGS[@]}"
fi
