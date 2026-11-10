# The native Rust Dawn CAD front door

This document describes the **Rust front door** of Dawn CAD: what it
answers itself, how the geometry is now computed **natively** through the
real OpenCascade, what the supervised Python geometry worker has become
(a development-only fallback), and what the live differential proves. It
replaces the earlier description of the **nine-route** slice and the
**six-native/ten-proxied** split, neither of which is the shape of the
product any more.

> The per-module status of the whole Rust port — every Python module, its
> Rust home, its tests, its differential and review evidence, the declared
> differences and what is still open — is in
> [rust-migration-status.md](rust-migration-status.md). This document is the
> front door's own record.

The front door is the **Studio service** now (ADR-0010 phase 2). It computes
its own geometry, owns the session journal, and starts **no Python process by
default**. The Python Studio server remains in the tree as the parity oracle;
the Python geometry worker remains as a development fallback. There is **no
Windows runtime, no COM, no Solid Edge, no code signing, no publication and no
performance or readiness claim** in this document beyond the evidence stated
below.

Chat and design pass the operator's CAD provider through unchanged:
**FreeCAD builds** (with the live differential evidence), **Solid Edge
refuses honestly on Linux**, and there is **no fallback** provider.

## The two layers

1. **Rust front door** — `backend/crates/dawn-cad-studio/`. It owns the HTTP
   boundary (Host / Origin / bearer / body-size gates), the settings and
   token stores, the deterministic local chat provider, the fixed-endpoint
   remote chat providers, the CAD-provider routing, **and the geometry**. Its
   default feature is `native-geometry`.
2. **Python reference server** — `python -m dawn_cad_agent.studio`, the parity
   oracle the differential harnesses drive.

### What the native geometry backend is

`src/native_geometry/` is the front door's geometry implementation. It is
the port of the Python `DesignService`, and it is backed by:

| Crate | What it owns |
|---|---|
| `dawn-cad` | the **OpenCascade adapter**: compile, measure, tessellate, STEP write and read, hidden-line drawings and exact-area sections — one narrow C++ shim over the real OCCT 7.9.3 SDK |
| `dawn-cad-providers` | the CAD provider **connections**: `FreeCADCmd` out of process, the Solid Edge loopback bridge |
| `dawn-cad-design-intent` | the `DesignIntent` contract, the part templates and the strict prompt parser |
| `dawn-cad-studio-journal` | the hash-chained session journal and the content-addressed artifact store (byte-compatible with the Python journal) |
| `dawn-cad-contracts` | the typed construction script and its canonical form |
| `dawn-cad-json`, `dawn-cad-persistence` | the canonical JSON and the lossless text rules |
| `dawn-cad-geometry`, `dawn-cad-step` | the reviewed analytic meshes and the analytic STEP writer (behind `native-primitives`, which `native-geometry` enables) — they answer the primitive `preview` / `export` / `handoff` routes |

**Geometry is never re-implemented in Rust.** `dawn-cad` **calls** OpenCascade
through one owned C++ adapter (`src/ffi/adapter.cpp`); it does not rewrite
OCCT. `Shape` owns exactly one kernel handle and is deliberately
`!Send + !Sync`; every C++ entry point catches `Standard_Failure`,
`std::exception` and `...`, so no exception crosses the C ABI. The Studio's
own geometry lock serialises the design, drawing and section work, exactly
like the Python `_GEOMETRY_LOCK`.

The **Python reference server** (`python -m dawn_cad_agent.studio`) still exists
and still serves the same public Studio API without the Rust front door in
front. The differential harnesses compare the two.

## The route surface: 18 native, 0 proxied

The Python public server exposes **16** Studio route-methods. The front door
exposes **18**: the same 16 plus the ADR-0011 view-only `POST /import` and
the provider model catalog `GET /providers/{id}/models`, which the Python
public server does not mount. **All 18 are answered by Rust in-process** —
7 of them directly, and 11 through the **geometry-backend seam**, which the
default build also answers natively. The Python geometry worker is started
only when `DAWN_CAD_STUDIO_GEOMETRY_WORKER` names one, and it is a development
fallback.

| Route | Owner |
|---|---|
| `GET /api/studio/health` | Rust |
| `GET /api/studio/integrations` | Rust |
| `GET /api/studio/providers` | Rust |
| `GET /api/studio/providers/{id}/models` | Rust (the provider model catalog) |
| `GET /api/studio/settings` | Rust |
| `POST /api/studio/settings` | Rust |
| `POST /api/studio/chat` | Rust |
| `POST /api/studio/preview` | Rust (the analytic primitives) |
| `POST /api/studio/export` | Rust (the analytic primitives) |
| `POST /api/studio/handoff` | Rust (the analytic primitives) |
| `POST /api/studio/design` | Rust (the native geometry backend) |
| `GET /api/studio/design/{id}/drawing` | Rust (the native geometry backend) |
| `GET /api/studio/design/{id}/section` | Rust (the native geometry backend) |
| `GET /api/studio/design/{id}/artifact/{kind}` | Rust (the native geometry backend) |
| `GET /api/studio/journal` | Rust (the native journal) |
| `GET /api/studio/journal/verify` | Rust (the native journal) |
| `GET /api/studio/providers/cad` | Rust (the provider connections) |
| `POST /api/studio/import` | Rust (the native view-only STEP import) |

The native service answers the whole public route surface: the Python
reference's route-methods plus the two native-only routes above. The
**geometry-backend seam** is answered natively by the default build (the
Python worker is an opt-in development fallback).

The `GeometryBackend` trait is the seam. The production implementation is
`NativeGeometryBackend`; it answers with the same bytes the Python worker
answered with, and the front door forwards the request body and the original
content type unchanged. `worker_differential.py --backend worker` runs the
same **295-case** matrix against the supervised Python worker: **0
mismatches** as well.

## The geometry worker is now a development fallback

- **Command.** `DAWN_CAD_STUDIO_GEOMETRY_WORKER` is either a JSON argv array
  (`["/path/python","-m","dawn_cad_agent.studio","--worker"]`) or a single
  executable path, in which case the fixed module arguments are appended.
  Whitespace splitting is never performed; a value that names an executable
  *and* arguments is refused rather than silently re-parsed. **The front door
  starts no worker at all unless this variable names one.**
- **Token.** 32 fresh random bytes rendered as 64 hexadecimal characters,
  passed **only** through `DAWN_CAD_WORKER_TOKEN`. It is never in argv and never
  logged; `worker_lifecycle` reads `/proc/<pid>/cmdline` and asserts that
  neither the token nor the variable name appears.
- **Lifeline.** `DAWN_CAD_WORKER_STDIN_LIFELINE=1` is set, so the worker stops
  when the front door closes its stdin. A dead front door cannot orphan a
  worker.
- **Readiness.** The worker prints exactly one `DAWN_CAD_WORKER_READY {json}`
  line; the front door reads it with a bounded 30-second timeout. The port,
  version and `design_available` flag come from that line.
- **Restart.** A dead worker is restarted with capped exponential backoff
  (250 ms → 5 s). `/health` publishes
  `geometry_worker {state, version, design_available}`.
- **Degradation.** While the worker is down, the native routes keep working
  and the geometry-backend seam routes answer
  `503 geometry_worker_unavailable`. **No
  mesh, STEP file or measurement is fabricated** in that state.
- **Isolation.** The worker binds `127.0.0.1:0`, refuses any `Origin`
  header, requires the exact `Host`, and requires the per-launch bearer.

## Chat and design: the provider is passed through

`POST /chat` carries an optional `cad_provider`; `POST /design` carries a
required `provider`. The front door does **not** check availability itself
and does **not** substitute a provider. It passes the operator's choice
unchanged, and the native backend alone decides whether the provider can
build.

- With `cad_provider: "freecad"` the backend runs `FreeCADCmd` and builds the
  model. The live differential includes that real chat turn: design
  `a9d04f8ff14e…`, provider `freecad`, version `1.1.4`,
  `measured_by: "FreeCAD"`, volume **35571.416047 mm³**, area
  **11889.101731 mm²**, envelope 60 × 45 × 40 mm, one valid solid,
  `verified: true` (5/5 checks), 568 triangles / 586 vertices. The reply
  text is byte-identical to the Python server's.
- With `cad_provider: "opencascade"` the real kernel builds it (the
  `opencascade` opt-in provider is `dawn-cad` itself).
- With `cad_provider: "solidedge"` on Linux the backend refuses with its own
  reason and the available providers. The front door relays that sentence
  verbatim, leaves `design: null`, and tries nothing else. No Solid Edge
  build has ever been executed on any host.
- With no `cad_provider`, the turn asks the operator to choose and builds
  nothing. OpenCascade is never selected automatically.

The cold-reload area fix lives in the native service too: a design restored
from the journal keeps its `surface_area_mm2`. See
[studio-limitations.md](studio-limitations.md#the-cold-reload-surface-area-bug-fixed).

## The shared STEP import ceiling

The view-only import has its own body ceiling, separate from the shared
256 KiB Studio limit. `DAWN_CAD_STEP_IMPORT_MAX_BYTES` has the worker's own
semantics:

| Value | Result |
|---|---|
| absent or blank | the 64 MiB default |
| an integer in `1 … 536 870 912` (1 B … 512 MiB) | that value |
| anything else | a startup refusal, with the worker's own message |

The front door resolves the value **once, before the worker is launched**,
enforces it on the public import route, and hands the same number to the
worker process. Both sides therefore accept exactly the same body; the front
door never raises the worker's ceiling. The CPython `int()` grammar is
ported, including single underscores between digits. One documented
difference: non-ASCII decimal digits are refused by the Rust resolver with
the worker's message.

## The live differential

The release binary runs against the live Python public server (and, for
worker-only routes, a directly launched Python worker). Every harness was
re-run on this host on 2026-10-20 **with the native backend**:

| Harness | Result |
|---|---:|
| `crates/dawn-cad-studio/tests/worker_differential.py` | **295 cases, 0 mismatches, 0 known gaps** |
| `crates/dawn-cad-studio/tests/python_differential.py` | **268 cases, 0 mismatches** |
| `crates/dawn-cad-studio/tests/replay_binary_corpus.py` | **56 cases, 0 mismatches** |
| `crates/dawn-cad-studio/tests/python_provider_dto_oracle.py` | **20 cases, 0 failures** |

The corpus replay used to be **red** (5 mismatches) while the front door
proxied the geometry. The native backend brought the corpus' own declared
normalisation with it, and the harness now reports `exact: 50`, `fields: 4`
(the corpus' declared volatile paths), `step structural: 2`, `skipped: 2`
(the 16 384-byte library body-limit configuration, covered by
`corpus_fixture`) and **0 mismatches**. That replay ran against corpus
digest `c6b4b2fcb71226d5ea7ec9f6af23bfd2af75de86d51c693c82a9feef0b370dbd`
(regenerated when the artifact-download route landed). The corpus was then
regenerated on 2026-11-03 for the UI removal; the three static-file cases
were removed and the digest is
`c6b4b2fcb71226d5ea7ec9f6af23bfd2af75de86d51c693c82a9feef0b370dbd`, the
value `backend/crates/dawn-cad-studio/tests/corpus_fixture.rs` pins now. The analysis is in
[rust-migration-status.md §5.7](rust-migration-status.md).

The 295 cases include three ADR-0011 chat cases — FreeCAD, OpenCascade and
Solid Edge — compared on reply text, design, provider, version, every
measured value, the checks and the view. Status, body bytes and the stable
and security headers are compared exactly. Only these are normalised:

- the Rust-only `geometry_worker` health block (the Python server has no
  worker);
- the volatile journal fields (`occurred_at`, payload and chain digests, the
  journal head), because two processes never share a chain;
- the generated STEP/FCStd digests on the provider chat cases, because those
  writers embed their build time; the values and the reply text are still
  compared exactly;
- STEP downloads are compared structurally (a real ISO 10303-21 solid with
  stable headers), not byte for byte;
- the **`opencascade` provider version** and the **display mesh vertex
  order** — the two declared native differences (§ below). The FreeCAD and
  Solid Edge identities are still compared exactly.

### The two declared native differences

1. **The kernel binding.** The native build links the **system OCCT 7.9.3**;
   the Python oracle imports the `cadquery-ocp` binding 8.0.1.1. The
   reported `opencascade` provider version therefore names a different kernel
   binding, and the harness replaces that one field with a placeholder **for
   the `opencascade` provider only**.
2. **The display mesh vertex order.** The two OpenCascade versions assemble
   the same STEP file with its faces in a different order, so the imported
   triangulation is the same geometry in a different order. The harness
   compares the mesh by an **order-independent fingerprint** — the sorted
   `(position, normal)` vertices and the sorted triangles, plus the exact
   vertex count, the triangle count, the bounds, the solids and the warnings.
   The two fingerprints are equal: the same 586 vertices, the same 568
   triangles, the same bounds.

Run them from `backend/` with the repository venv:

```bash
../.venv/bin/python crates/dawn-cad-studio/tests/worker_differential.py
../.venv/bin/python crates/dawn-cad-studio/tests/python_differential.py
../.venv/bin/python crates/dawn-cad-studio/tests/replay_binary_corpus.py
../.venv/bin/python crates/dawn-cad-studio/tests/python_provider_dto_oracle.py
```

## Build and run

The release build is a root-workspace build:

```bash
cd backend
cargo build --release --locked -p dawn-cad-studio
```

Launch the front door. **No worker, no Python, no virtual environment:**

```bash
cd /home/v9i/Projects/DawnCAD-Agent
export DAWN_CAD_STUDIO_TOKEN=devtoken-0123456789abcdef
backend/target/release/dawn-cad-studio \
  --host 127.0.0.1 --port 8796 \
  --data-dir /tmp/dawn-cad-studio-data
```

The token must be **16–128 characters**; a shorter one refuses startup. The
process prints one JSON launch banner, then serves on loopback. In another
shell:

```bash
curl -fsS -H "Authorization: Bearer devtoken-0123456789abcdef" \
  http://127.0.0.1:8796/api/studio/health
curl -fsS -H "Authorization: Bearer devtoken-0123456789abcdef" \
  http://127.0.0.1:8796/api/studio/providers/cad
```

The health document must contain `design_available: true` and
`step_available: true`; the provider probe must carry a live version or a
live reason for each of the three providers. A FreeCAD chat turn:

```bash
curl -fsS -H "Authorization: Bearer devtoken-0123456789abcdef" \
  -H "Content-Type: application/json" \
  -d '{"provider":"local","prompt":"Design a machined aluminum L-bracket for a 40 mm mounting plate, 8 mm wall thickness, with a 10 mm centered bore and 4x M5 corner mounting holes.","cad_provider":"freecad"}' \
  http://127.0.0.1:8796/api/studio/chat
```

This was run on this host: the turn returned `provider: "freecad"`,
`version: "1.1.4"`, volume `35571.416047 mm³`, area `11889.101731 mm²`,
`verified: true`, and stayed identical after a cold restart with the design
served `cached: true` and its area intact.

To develop against the **Python worker fallback** instead, set
`DAWN_CAD_STUDIO_GEOMETRY_WORKER` explicitly:

```bash
export DAWN_CAD_STUDIO_GEOMETRY_WORKER="[\"$PWD/.venv/bin/python\",\"-m\",\"dawn_cad_agent.studio\",\"--worker\"]"
```

### Serving the new UI (option A, restored 2026-11-03)

`dawn-cad-studio` serves the built UI from the same loopback origin as
`/api/studio`, so the page passes the Origin guard and its `connect-src
'self'` CSP. The root is resolved in this order:

1. `--static-dist <dir>`, which must contain an `index.html` (a bad value
   refuses startup with exit code 2);
2. `DAWN_CAD_STUDIO_DIST`, when it names a usable directory (an unusable value
   is ignored so a stale variable cannot block a launch);
3. a walk up from the executable's directory, then the working directory,
   looking for `ui/dist`;
4. nothing: the server then has no static route at all.

```bash
backend/target/release/dawn-cad-studio \
  --host 127.0.0.1 --port 8796 \
  --data-dir /tmp/dawn-cad-studio-data \
  --static-dist ui/dist
```

The chosen root (or `null`) appears once in the JSON launch banner as
`static_root`. Static serving applies to `GET`/`HEAD` on non-`/api` paths
only and runs after the Host, Origin and mutating-bearer gates; a page load
needs no bearer token, while `/api` keeps every guard. The root is fixed,
traversal and symlink escapes are refused, directories are never listed, an
extensionless route falls back to `index.html`, and a missing asset with an
extension is a `404`. `index.html` is `Cache-Control: no-cache`; a
content-hashed asset is immutable; every static response carries the API
security headers, and HTML carries the API CSP plus `worker-src 'self'
blob:`.

### Launch nonce

When `DAWN_CAD_STUDIO_LAUNCH_NONCE` is set in the backend's environment (a
desktop shell mints one per launch), `GET /api/studio/health` echoes it in
the `x-dawn-cad-launch-nonce` response header and never in the body. A value
that cannot be written as a header is ignored. The shell uses the echo to
prove that the process answering is the child it spawned rather than a stale
listener on the same port.

## Verification on this host

Linux, Python 3.14.8, OCP 8.0.1.1, OCCT 7.9.3, FreeCAD 1.1.4,
rustc/cargo 1.99.1.

### Run in this docs pass (2026-10-20)

| Command | Result |
|---|---|
| `cd backend && cargo test --workspace --locked --release` | **449 passed**, 0 failed, 0 ignored (of which `dawn-cad-studio` is 175) |
| `cd backend/crates/dawn-cad && cargo test --locked --release` | **118 passed** (75 after the core, +43 from the HLR drawing and the section) |
| `cd backend/crates/dawn-cad-studio-journal && cargo test --locked --release` | **60 passed** |
| `cd backend/crates/dawn-cad-providers && cargo test --locked --release` | **40 passed** |
| `cd backend && ../.venv/bin/python crates/dawn-cad-studio/tests/worker_differential.py` | **295 cases, 0 mismatches, 0 known gaps** |
| `cd backend && ../.venv/bin/python crates/dawn-cad-studio/tests/python_differential.py` | **268 cases, 0 mismatches** |
| `cd backend && ../.venv/bin/python crates/dawn-cad-studio/tests/python_provider_dto_oracle.py` | **20 cases, 0 failures** |
| `cd backend && ../.venv/bin/python crates/dawn-cad-studio/tests/replay_binary_corpus.py` | **56 cases, 0 mismatches** |

### Carried over from the previous docs pass (not re-run here)

| Command | Result then |
|---|---|
| `cd backend && cargo fmt --all --check` | clean |
| `cd backend && cargo clippy --workspace --all-targets --locked -- -D warnings` | clean |
| `cd backend && cargo build --workspace --release --locked` | success |
| the launch, health, providers, FreeCAD chat, Solid Edge refusal, no-provider and cold-reload curls | all as described above; journal verify `ok: true` |

**Not run in this docs pass** (and not claimed): `cargo fmt`/`clippy` per
crate, `pip install -e ".[geometry]"`, the Windows cross-check
(`cargo check -p dawn-cad-studio --target x86_64-pc-windows-gnu` is blocked by
the missing MinGW C toolchain that `ring` needs), and any Solid Edge build.

## Honest limits

- The front door **is** the Studio service now, and it computes its own
  geometry, journal and provider connections. The Python Studio server and
  the Python worker remain in the tree as the parity oracle and the
  development fallback; nothing was deleted, and the Python reference is
  still the oracle the differentials compare against.
- **Solid Edge is unproven.** On Linux it refuses honestly; on Windows the
  ADR-0008 bridge and the COM runtime have never been exercised here, and
  the bridge still has no verified native build executor.
- **Windows is unexecuted.** No Windows runtime claim is made.
- **No performance or memory claim** is made. No benchmark was run.
- Generated STEP/FCStd digests are build-time artifacts; never use a
  cross-process digest as a parity oracle. Compare size, geometry and the
  front door's own receipt instead.
- The agent runtime is **not** part of the front door. It is now ported and
  accepted in its own right (`dawn-cad-runtime`, 112 tests), but it is not
  composed into the front door and no runtime cutover is claimed.
- The frozen corpus's **host-dependent** records are not a contract. The
  `studio.cad_providers` case records the CAD-provider probe of the machine
  that generated the corpus; a different host answers differently, and that
  is a fact of the corpus, not a defect of the front door.