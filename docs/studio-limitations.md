# Dawn CAD limitations, engineering safety, testing

> Scope: what this project explicitly does **not** ship, the scope of the
> chat-first agent, the CAD-provider model and the OpenCascade
> geometry/estimation backend, what an engineer must still do by hand, and
> the procedure to test the backend honestly.
>
> This document is the source of truth for honesty claims. The README
> links to it; the studio backend must continue to honour every claim here.
>
> **Current state (2026-12-16).** Dawn CAD Studio ships as the native Rust
> `dawn-cad-studio` HTTP service (ADR-0010 phase 2) paired with the React 19 +
> Electron desktop client (`ui/`), plus the Python reference/parity oracle.
> Conversations and UI preferences persist in backend SQLite
> (`studio-state.sqlite3`); API keys default to the OS Keychain in desktop
> launches (`DAWN_CAD_STUDIO_CREDENTIAL_STORE=auto`) with `0600` file fallback.
> **Solid Edge needs a Windows host** and has never built a part; **FreeCAD is
> detected on the system, never bundled**. The Python geometry worker is a
> **development-only opt-in**, not a product layer.

## Roadmap of limitations

The studio is a **preview build**. The following items are open and
will not be silently patched over:

### Native vendor integrations

- **SOLIDWORKS** — Windows COM automation. Requires a licensed
  installation of SOLIDWORKS on the host. The studio backend does not
  ship a COM bridge. The integration row reports
  `status: native_unavailable` with `platforms: ["windows"]`,
  `host_sdk_required: ["SOLIDWORKS"]`, and `notes: "Requires licensed
  SOLIDWORKS installation; COM automation not implemented in this
  wave"`.
- **Solid Edge** — Windows COM automation through the ADR-0008 bridge.
  This is the one vendor bridge that exists: the protocol, the bridge
  service and a native Rust client for protocol v1 are in the tree. It is
  **fixture-tested, not live-proven** — no Solid Edge build has ever been
  executed, and the bridge milestone that has landed has no production
  native executor. It needs a **Windows host with a licensed Solid Edge
  installation**; on any other host the provider refuses with the reason.
  See [cad-providers.md](cad-providers.md).
- **AutoCAD** — `.NET` plugin / ObjectARX / automation. Requires
  licensed AutoCAD and a registered plugin assembly. The studio
  backend does not ship one. Integration row reports
  `native_unavailable` with `host_sdk_required: ["AutoCAD",
  "AutoCAD .NET plugin"]`.
- **Fusion 360** — Add-in. Requires a Fusion installation and an
  installed add-in from this repository. The studio backend does not
  ship arbitrary external Python; the Fusion add-in lives in a
  separate, future distribution.

A future wave may publish a vendor bridge; until then the studio
correctly refuses any "launch / connect / drive" claim. The Solid Edge
bridge is the one that exists, and it is still refused as a *proven*
capability because no live build has run.

### Analysis solver integrations

The integration registry lists five solver names as **representative
target integrations**: ANSYS Mechanical, Abaqus, COMSOL, Simcenter
Nastran, and Altair OptiStruct. They are **not** a ranked top-five
and **not** evidence-backed market leaders. The five-name set is a
request artefact from the wave brief; the studio asserts no
market-share claim about any of them.

The studio does **not**:

- Launch any solver executable.
- Read any solver result file (`.frd`, `.odb`, `.csv`, `.txt`, etc.)
- Fabricate a maximum displacement, a maximum von Mises stress, a
  factor of safety, or a pass/fail verdict.
- Provide a placeholder stub function that returns plausible numbers
  when the solver is absent.

Every analysis handoff returns either a neutral geometry file (STL or
STEP) or an honest `analysis_solver_not_available` error. The studio
never substitutes a stand-in computation for a real one.

### Open-source tools

- **FreeCAD** is now a real **CAD provider**, reached through the native
  `dawn-cad-providers` connection. The studio does not import FreeCAD into
  its own process: it runs `FreeCADCmd` as a subprocess with a scrubbed
  environment and drives the `adapters/freecad` distribution through its
  documented entry point. The probe finds `FreeCADCmd` / `freecadcmd` on
  `PATH` and runs `<exe> --version` with a 20 s timeout; the version
  reported on the dev host is **1.1.4**. **FreeCAD is detected, never
  bundled**: the installed app carries the adapter and its Python
  dependencies vendored per CPython ABI (**cp311, cp312, cp313, cp314**),
  puts only the matching directory on `sys.path`, and needs no virtualenv
  and no `PYTHONPATH`. A FreeCAD on an unsupported Python is reported as
  provider-**unavailable** with its exact version, never as a crash. See
  [cad-providers.md](cad-providers.md) for the full contract, the 28/28
  corpus result and the assembly-export semantics.
- **OpenSCAD** is reported separately with status `discovered` /
  `not_found`. The studio does not embed an OpenSCAD interpreter
  and does not auto-execute user-supplied `.scad` scripts. There is
  no CSG-only route.
- **OpenCascade.js (WASM)** is a port of OpenCascade compiled to
  WebAssembly that could, in a future wave, give the studio a
  browser-side B-rep kernel. It is **not** used in this wave; the
  preview path is server-side analytic triangulation, not a
  browser-side B-rep. See
  <https://github.com/donalffons/opencascade.js>.

### The CAD providers

- **There is no default CAD provider.** The composer starts with no CAD
  target; a design turn with no target asks the operator to choose and
  builds nothing. OpenCascade is labelled **opt-in** and is never
  selected automatically.
- **The provider that built the model is the only measuring authority.**
  A provider that reports no property is shown as `—` with the check
  status `not_reported`; Dawn CAD never substitutes a number from another
  engine. FreeCAD reports no centroid and no mass, and both stay `—`.
- **Solid Edge has no live proof.** The Windows bridge, the protocol-v1
  client and the `ConstructionScript` lowering are tested against
  contract fixtures. No Solid Edge build has been executed, so no Solid
  Edge part, mass property or export is claimed. On a non-Windows host
  the provider refuses with a reason rather than pretending.
- **The service and the Python reference share the same provider rule.**
  Chat and `POST /design` through the **native Studio service** pass the
  selected provider through unchanged, and the backend alone decides
  whether that provider can build here. FreeCAD builds there: the live
  differential includes the real FreeCAD chat turn (design
  `a9d04f8ff14e…`, volume `35571.416047 mm³`, area `11889.101731 mm²`,
  `verified: true`) and matches the Python server case for case. On Linux,
  Solid Edge refuses in the backend's own wording and the turn carries
  `design: null`; **no other provider is tried**. There is no fallback and
  no automatic selection. See
  [cad-providers.md](cad-providers.md#chat-and-design-through-the-front-door).
- **The Solid Edge bridge caps a procedure at 8 parts.** The script budget
  is 64 components, so a Solid Edge design can never use the whole
  budget: a script that compiles to more than 8 parts is refused before it
  reaches the bridge. The protocol's 600-operation cap is a second line of
  defence that a contract-valid script cannot reach (the maximum is 543
  operations).

### What is still slow, capped or unbounded

These are the limits that remain after the 2026-10-21 wave. Each one is
measured or configured, not estimated.

- **A 500-step FreeCAD build is slow.** Measured on FreeCAD 1.1.4 with
  the real `FreeCADCmd`: a 202-step plate with 100 pockets takes **58.8 s**
  in the provider (59.8 s through the Studio), and a 500-step plate with
  249 pockets takes **1 009.5 s (16.8 min)** idle and **1 250 s (20.8 min)**
  under load. The contract allows the 500-step design and the **1 800 s**
  FreeCAD deadline covers it, but with much less margin on a loaded host,
  and it is not a pleasant chat turn. The cost is superlinear in the
  number of pockets, because every pocket recomputes the body to measure
  what it removed.
- **The Solid Edge 8-part cap** is far below the 64-component script
  budget, so a Solid Edge design cannot use the whole design budget.
- **The Windows process-tree kill uses `taskkill /T /F`, not a Job
  Object.** Every CLI turn runs in its own process group, and a timeout,
  a failure or a client disconnect kills the **whole group**, not only the
  direct child. On Unix that is `kill_process_group(SIGKILL)` with a direct
  kill of the child as a backstop. On Windows the documented OS tool
  `taskkill /T /F /PID <pid>` walks the parent/child tree instead of a Job
  Object with `KILL_ON_JOB_CLOSE`. A Job Object would be the stronger
  mechanism (it is what the sandboxed tool runner uses), but it needs a
  Windows host to land and prove safely. **Neither the `.cmd` resolution
  nor the `taskkill` fallback has been executed on a Windows host from
  this repository**: the Windows-only fragments are type-checked against
  the `x86_64-pc-windows-msvc` target, and that is the honest limit of
  the proof.
- **The journal is append-only; binary artifacts now support safe pruning.**
  Every design stores its script, its STEP and its native artefact (for
  FreeCAD, the `.FCStd`) in the content-addressed store, and the journal appends
  the turn's events. The files live under the studio data directory:

  ```
  <studio data dir>/studio-journal.sqlite3     the hash-chained journal (append-only)
  <studio data dir>/studio-state.sqlite3       conversations and UI preferences
  <studio data dir>/artifacts/objects/<xx>/<digest>   the artefacts
  ```

  To preserve the SHA-256 hash chain, journal rows and small `script` JSON
  artefacts are **never** deleted automatically. Large binary build blobs
  (`step`, `fcstd`, `stl`) and unreferenced orphan files can be inspected via
  `GET /api/studio/storage` and safely reclaimed via
  `POST /api/studio/storage/prune` (with `dry_run` preview, `keep_latest`, and
  `pinned_design_ids` protection, plus Settings -> Data & privacy in the UI),
  while always protecting active workspace designs. Operators may also set a
  soft quota warning via `DAWN_CAD_STUDIO_STORAGE_QUOTA_BYTES`.
- **The live model name of a subscription CLI is unknown.** The CLIs do
  not report which model they picked, so the studio says
  `Codex CLI default model (chosen by Codex)` and points at the model
  picker, where pinning a model makes the reply name it. See
  [Provider honesty](#provider-honesty).
- **The artifact download cap is 64 MiB, and it is independent of the
  STEP-import ceiling.** The download route refuses anything larger than
  **64 MiB** with `413 artifact_too_large`, while the journal's own
  per-artifact ceiling is `max(64 MiB, DAWN_CAD_STEP_IMPORT_MAX_BYTES)`. So a
  host that raises `DAWN_CAD_STEP_IMPORT_MAX_BYTES` above 64 MiB can *store*
  a bigger STEP and still cannot *download* it. The cap is the download
  contract, not an accident.
- **In-process OpenCascade builds honour cancellation cooperatively via
  `Message_ProgressIndicator::UserBreak()`.** The out-of-process FreeCAD build
  has its **whole process group** killed promptly when the client disconnects.
  The native in-process OCCT build wires the cancellation token into OCCT's
  `Message_ProgressIndicator` across booleans (`BRepAlgoAPI_Cut`,
  `BRepAlgoAPI_Fuse`, `BRepAlgoAPI_Common`), meshing
  (`BRepMesh_IncrementalMesh`), and helical sweeps (`BRepOffsetAPI_MakePipeShell`)
  in addition to step/phase boundaries. Operations inside OCCT that do not poll
  progress may still run until the next OCCT checkpoint. The **Python
  reference** cannot cancel a running synchronous build at all: its `/design`
  route runs inside the FastAPI thread pool. Cancellation is **native-only**,
  and the native service is the shipped path. See
  [studio.md](studio.md#cancelling-a-turn).

### Geometry limits

- The preview is a **triangle mesh**, not exact B-rep. A client that
  renders the preview shows a tessellation, not a parametric solid.
- STEP export requires the **native kernel**. The default build links
  OpenCascade 7.9.3 through `dawn-cad`, and the analytic primitives are
  written by `dawn-cad-step`. A **portable** build
  (`cargo build -p dawn-cad-studio --no-default-features`) links no kernel and
  reports `design_available: false`; the export route then answers `503`
  with an actionable message. The studio never ships a placeholder STEP.
- The preview mesh generators are covered by regression tests
  (`tests/unit/test_studio_geometry.py` for the Python reference, the
  `dawn-cad-geometry` crate for the native path). An independent check this
  wave computed positive (outward) signed volumes for a box, a
  cylinder, and a sphere, so triangles now wind consistently outward
  and the earlier winding-defect warning has been removed.
- Primitive counts are bounded. The studio backend rejects requests
  whose parameters would produce more triangles than the
  configuration allows; the limit is operator-tunable through
  `DAWN_CAD_STUDIO_MESH_LIMIT`.

### Nominal geometry estimates

The workbench presents a nominal bounding envelope and nominal
analytical volume and surface-area estimates for the active
primitive. Their exact scope:

- **Nominal, closed-form, ideal-primitive values.** Volume is shown in
  `mm³` and `cm³`, surface area in `mm²` and `cm²`, and the bounding
  envelope (with its envelope volume) in `mm` / `mm³`. The values are
  the closed-form formulas for the ideal primitive (box `xyz` /
  `2(xy + yz + zx)`; cylinder `πr²h` / `2πr(r + h)`; sphere
  `(4/3)πr³` / `4πr²`) computed from the same validated parameters the
  preview mesh uses. Unit conversions are nominal: `1 cm³ = 1000 mm³`
  and `1 cm² = 100 mm²`.
- **Not solver output.** These numbers are a sizing aid. They are not
  measured from the tessellation, not a stress, displacement, factor
  of safety, fatigue life, mass, or certification, and never a
  fabricated FEA/CFD result.
- **Bounding envelope is server-verified.** The preview route returns
  the mesh and its `bounds`; the bounding envelope is re-derived from
  that server mesh, so a local approximation can be compared against
  the server result.
- **Exact B-rep confirmation needs the kernel.** Exact B-rep volume and
  area mass properties are confirmed with OpenCascade's `BRepGProp` by the
  native `dawn-cad` adapter (the default build links the **system OCCT
  7.9.3**; the Python reference uses the `cadquery-ocp` binding
  **8.0.1.1**). The exported STEP shape round-trips to within `1e-7`
  relative of the closed-form volume. Without a linked kernel (a portable
  `--no-default-features` build), STEP export returns `503` and no exact
  mass property is claimed.
- **Tessellation is not exact.** The analytic preview mesh approximates
  curved surfaces. The sphere tessellated volume is `1.066 %` below the
  analytic sphere volume at the default resolution; the estimate table
  reports the analytic ideal value, not the tessellated one.

### Provider honesty

- The studio never claims to use a model the user has not configured.
  The `/api/studio/providers` route is the source of truth.
- The three **subscription** routes (`claude_code`, `codex_cli`,
  `opencode_cli`, plus the historical alias `codex`) run the operator's
  own CLI as a subprocess. A route is `configured` only when the probe
  found the binary **and** the CLI reported that it is signed in; the
  studio reports *that* the CLI is signed in, never *as whom*, because the
  probe interprets only a bounded signed-in verdict from the CLI's own
  status command (JSON `loggedIn` for Claude, an explicit negative text
  check for Codex). The raw status output never leaves the probe.
- The live **model name of a subscription CLI is unknown**. The CLIs do
  not report which model they picked when the request names none, so the
  studio says exactly that — `Codex CLI default model (chosen by Codex)` —
  and never invents a model name. Pinning a model in the picker makes the
  reply name it.
- The availability probe is **cached and non-blocking**: a route answers
  from the cache, and a first probe that has not finished inside the 600 ms
  route budget is reported as `checking...`, never as "unavailable". The
  verdict lands in the background; the UI refreshes pending rows for a
  bounded window and offers an explicit **Check again**, so a first render
  does not stay on `checking...` until a workspace reload.
- Subscription access and API access are distinct plans billed
  separately by the provider. The studio never converts a subscription
  turn into a paid API call and never reuses an inherited
  `OPENAI_API_KEY` for the subscription path.
- The studio exposes no arbitrary-provider escape hatch: the accepted
  provider identifiers are fixed in the request schema, and only
  `openai` and `openrouter` perform a real remote API call.
- The studio does not assert legal or terms-of-service claims about
  third-party products. Provider-side eligibility is the provider's
  decision, not the studio's.

## Engineering safety

Dawn CAD is a chat-first Mechanical Engineering Agent with an
integrated OpenCascade geometry, estimation, and neutral-file handoff
workbench. It captures intent in chat, builds parametric geometry,
reports nominal estimates, and exports a neutral file. It is **not** an
engineering analysis tool. The following items must remain outside the
studio's scope until a future wave decides otherwise with explicit
evidence:

- **No FEA, no CFD, no solver of any kind.** The studio runs no finite
  element, no finite volume and no fluid solver. It never reports a
  displacement, a stress, a von Mises value, a factor of safety, a fatigue
  life or a pass/fail verdict, and it never fabricates one when a solver is
  absent.
- **Nominal estimates are not analysis.** The volume, surface-area,
  and bounding-envelope figures are closed-form values for the ideal
  primitive. They do not model material, load, constraint, mesh, or
  environment, and they carry no safety margin or certification.
- **A provider's measured volume is not an analysis result either.** A
  measured `35571.416047 mm³` is a geometric fact about a shape; it says
  nothing about whether the part will carry a load.
- **Tolerances are declared, not analysed.** A tolerance string
  (`"Ø10 H7"`, `"ISO 2768-m"`) is **what the operator said**. Dawn CAD
  computes no fit class, no limit, no deviation, no stack-up and no GD&T
  call, and it never resolves a fit. The UI labels the list
  *"declared — not analysed"* and the empty state says plainly that the
  backend reports declared limits only.
- **"B-Rep Verified" means three things and nothing more**: the provider's
  measurement agrees with the declared envelope, the model is a valid
  solid, and it has the expected solid count. It is not a strength,
  fatigue or manufacturability verdict.
- **STEP geometry is not ready-to-solve analysis.** STEP is a
  boundary representation. To run analysis an engineer must still
  choose a meshing strategy, mesh the body, assign materials,
  apply loads, apply boundary conditions, choose a solver, run the
  solver, and interpret the result. The studio's role ends at
  exporting a file the next tool can read.
- **No material database.** The studio does not store a material
  catalogue and does not look up Young's modulus, Poisson's ratio,
  yield strength, density, or fatigue data. The user supplies
  material data to the next tool. A declared `material` string is a
  label, not a density, and no density is inferred from it.
- **No unit system beyond length.** The studio accepts dimensions in
  millimetres and treats them as nominal. It does not enforce a
  unit system on mass, force, pressure, temperature, or any other
  quantity. Exporting a STEP file does not commit the user to any
  particular unit interpretation downstream.
- **No tolerance stack-up, no GD&T.** These are engineering
  decisions, not parametric primitives.
- **No certification, no regulatory claim, no signed-off design.**
  Files produced by the studio carry no provenance beyond the
  operator's local environment. They are not engineering deliverables
  in any regulatory sense.
- **The session journal is a session log, not a revision system.** The
  studio now keeps its **own** SQLite journal and artifact store under
  its data directory, so a design turn, its provider build, its artefact
  digests and its measurements can be audited afterwards. That journal is
  **not** the kernel's revisioned, content-addressed store: the studio
  saves no revisions, marks no approvals and shares no state with the
  core `DawnCadApplication`, which remains the system of record. The
  journal's chain verifies its own integrity; it certifies nothing about
  the engineering.

## The native Studio service and the Python geometry worker

The studio has **one** back end on the product path, and the split that used
to exist is deliberately gone (ADR-0010 phase 2):

- The **native Studio service** (`backend/crates/dawn-cad-studio/`) owns the
  HTTP boundary, the settings and token stores, the chat providers, the
  CAD-provider routing **and the geometry**. The geometry
  comes from the **real OpenCascade 7.9.3** through `dawn-cad`, one narrow
  C++ adapter (`src/ffi/adapter.cpp`) that calls OCCT and never rewrites
  it. `dawn-cad-providers` owns the provider connections,
  `dawn-cad-design-intent` owns the strict intent parser, and
  `dawn-cad-studio-journal` owns the hash-chained session journal and the
  artifact store.
- The **Python geometry worker** is a **development-only opt-in**. It is
  started **only** when `DAWN_CAD_STUDIO_GEOMETRY_WORKER` names one, and there
  is **no development default** any more. It is not started by the
  service unless the operator asks for it, so a default launch starts no
  Python process at all.

Consequences a user must understand:

- **One runtime ships.** The boundary that used to carry the geometry is
  now in-process, behind the same authenticated loopback API with a fixed
  route list.
- The worker, when it is used at all, is **not browser-facing**: it binds
  `127.0.0.1:0`, refuses any `Origin` header, requires the exact `Host`,
  and requires a per-launch bearer token that is passed **only** through
  the environment, never in `argv` and never in a log.
- The worker is **restarted** with a capped backoff (250 ms → 5 s) if it
  dies. While it is down the geometry routes answer `503
  geometry_worker_unavailable` and the native routes keep working. **No
  mesh, no STEP file and no measurement is fabricated in that state.**
- **The split does not duplicate provider logic.** A chat or design turn
  carries the operator's CAD provider through unchanged; the backend alone
  decides whether it can build here. FreeCAD builds through the service,
  Solid Edge refuses honestly on Linux, and no fallback provider is tried.
  The live differential passes the real release binary against the live
  Python server: **295 / 268 / 20 / 56 cases, 0 mismatches**. See
  [The frozen corpus is not all contract](#the-frozen-corpus-is-not-all-contract).
- The **Python reference server** still exists and is still the parity
  oracle. Nothing was deleted; the Python tree survives as the oracle every
  differential compares against.
- The **native primitive geometry** crates (`dawn-cad-geometry`, `dawn-cad-step`)
  are **on the default path**: the `native-geometry` feature enables
  `native-primitives`, and the analytic meshes and the analytic STEP writer
  answer the primitive `preview` / `export` / `handoff` routes. The explicit
  portable build is `--no-default-features`, which links no kernel and
  reports `design_available: false`.
- **Two differences are declared, and only two.** The native build links
  the **system OCCT 7.9.3** while the Python oracle imports the
  `cadquery-ocp` binding **8.0.1.1** (the reported `opencascade` provider
  version therefore names a different binding), and the two OpenCascade
  versions assemble the same STEP file with its faces in a different order
  (the display mesh is compared by an order-independent fingerprint). The
  geometry, the measurements, the checks, the drawing and the section are
  identical. The full list is in
  [rust-migration-status.md §4.8](rust-migration-status.md).

## The core API status bug (fixed)

A latent defect in `src/dawn_cad_agent/api/errors.py` was found and fixed in
this wave. The handler compared an `HTTPException`'s status against
`status.HTTP_500_BAD_REQUEST`, a name Starlette does not define. Reading
the missing name raised an `AttributeError` **inside** the handler, so for
every status of 400 or more that was not 404, 405 or 413 the handler never
answered and the caller received a generic `500 internal_error` instead of
the status it asked for.

| Raised status | Before | After |
|---|---|---|
| 400, 401, 403, 409, 418, 429, 499 | `500 internal_error` | the same status, `request_rejected`, detail cut to 128 code points |
| 404 / 405 / 413 | unchanged | unchanged |
| 500 | `500 internal_error` | unchanged (byte-identical) |
| 501 … 599 | `500 internal_error` | the same status, `internal_error` |

The 500 case was byte-identical before and after, which is why the defect
hid so well.

Two honest notes:

- The fix was **one comparison**. It is covered by 19 new Python
  regression tests (13 of them fail on the pre-fix source) and the Rust
  port of the handler now follows the fixed behaviour, with a 591-case
  live differential that reports **0 mismatches** and is
  mutation-sensitive.
- The API module still echoes the detail of a 4xx (cut to 128 code
  points). The **studio** module applies a stricter rule and drops a
  credential-shaped or over-long detail. That policy difference was **not**
  changed by the fix; if the API module should refuse credential-shaped
  details too, that is a separate change to the same handler.

## The cold-reload surface-area bug (fixed)

A second latent defect was found and fixed in this wave, in the shared Python
geometry worker. `service.py` wrote the
measured payload as `surface_area_mm2` but the cold-reload reader looked for
`area_mm2`. Every design restored from the session journal therefore had
`measured.surface_area_mm2: null`, and the agent card showed `—` for area
after a worker or server restart. The volume, envelope, validity and every
check survived, so the design still worked; only the area was lost.

The fix is **reader-only**:

```python
area = _finite_or_none(value.get("surface_area_mm2"))
if area is None:
    area = _finite_or_none(value.get("area_mm2"))   # legacy fallback
```

The written payload format is untouched, so existing journals restore
correctly and a payload that carries both keys keeps the real value. The
**native** geometry service carries the same reader, so the product path
and the reference server behave identically.

The tests read the journal's own canonical `payload_json` for the
`provider.build.completed` event, assert that the stored bytes carry
`surface_area_mm2`, then open a second service on the same data directory
and assert that the area (`11889.101731 mm²`) and volume survive. There is
also an HTTP cold-restart test with two applications on one data directory,
and a written/legacy reader test. The cold-reload tests **fail on the old
reader** with `assert None == 11889.101731097317` and pass after the fix.
I re-ran the live path through the Rust service: after a restart against
the same data directory, the FreeCAD design came back `cached: true` with
`surface_area_mm2: 11889.101731`.

## Test hygiene: the user's data directory

> **USER DATA IS OFF LIMITS.** The user's real data directory
> `/home/v9i/.local/share/dawn-cad-agent/**` is the user's own work: their
> designs, their revisions, their approvals and their journal. No test, no
> differential, no probe and no manual command of this project may open it.
> Since 2026-10-20 every shell session must first run
>
> ```bash
> export RUSTUP_HOME=/home/v9i/.rustup CARGO_HOME=/home/v9i/.cargo
> export HOME=$(mktemp -d) DAWN_CAD_AGENT_DATA_DIR=$(mktemp -d) \
>        DAWN_CAD_STUDIO_DATA_DIR=$(mktemp -d) XDG_DATA_HOME=$(mktemp -d)
> ```
>
> and pass explicit temporary `--data-dir` values. The path is never typed
> into a command.

### The one incident, and its assessment

On **2026-10-20 at 05:35:30 +0530**, a worker of the `cli-r1` cell made a
shell quoting mistake and ran the native `dawn-cad-agent` binary **once with the
process HOME**. That invocation ran `init`, so the application opened and
closed the existing user data directory and **rewrote `dawncad.sqlite3`** — the
kernel-state snapshot write that `close()` performs.

What it did **not** do:

- no design, no revision, no approval and **no journal event** was written;
- **no token was read**;
- no other file in that directory changed its modification time;
- the worker did not attempt to repair or further modify the directory.

The assessment: the exposure is **real but bounded**. The file the write
touched is the SQLite database, and the write is the kernel-state snapshot
that `close()` performs — the policy and budget state of the application,
serialised under the reserved `kernel-state:` namespace. So the *bytes* of
the user's database may have changed even though the *engineering record*
did not. The journal is append-only and no event was appended, so the
recorded history is intact and verifiable.

Two honest caveats:

- The incident report states that **no other file** in the directory changed
  its modification time. It does **not** state whether the size, modification
  time and inode of `dawncad.sqlite3` **itself** were compared before and
  after. That check was added later, by the isolation work described below,
  and it could not be applied retroactively to this incident.
- **No repair was attempted**, and none should be attempted without the
  user's decision. The kernel-state snapshot is re-derived from the state
  the application itself restored, so the recorded policy and budget are the
  same facts in a freshly serialised form — but the *bytes* are not
  guaranteed to be identical to what was there, and "probably equivalent" is
  not a proof.

The response was procedural: the wave conventions gained the **USER DATA
rule** quoted above, and every test, differential and probe since then uses a
temporary `HOME` and temporary data directories.

### The isolation work

The `test-isolation` cell of the design-turns wave made the isolation a
property of the test suite instead of a habit:

| File | Change |
|---|---|
| `tests/conftest.py` | New. An autouse, function-scoped `isolate_user_data_dirs` fixture plus the `isolated_home`, `isolated_xdg_data_home`, `isolated_dawn_cad_data_dir` and `isolated_studio_data_dir` helpers. |
| `tests/unit/test_data_dir_isolation.py` | New. Pins the fixture contract and proves the default resolution lands under the temporary `HOME`. |
| `tests/unit/test_studio_server.py` | `test_token_is_never_echoed_in_any_response` no longer builds the application with `data_dir=None` (which resolved to the **real** default store); it uses the test's temporary `data_dir`. |

For every test, before the body runs, the fixture redirects `HOME`,
`XDG_DATA_HOME`, `DAWN_CAD_AGENT_DATA_DIR` and `DAWN_CAD_STUDIO_DATA_DIR` into the
test's `tmp_path`, and then **asserts** that `Path.home()` is the isolated
one — so a platform that ignored the override would fail loudly instead of
silently falling back to the real home. The fixture mirrors the production
layout (the studio directory inside the core data directory) and covers all
three resolution orders the suite can reach: `DAWN_CAD_STUDIO_DATA_DIR`,
`DAWN_CAD_AGENT_DATA_DIR`, and `Path.home() / ".local/share/dawn-cad-agent"`.

### The proof

The proof used **`stat` and `ls` only** — the user's files were never opened,
read, modified or deleted.

| File | Baseline (size, mtime epoch, inode) | Final |
|---|---|---|
| `studio/studio-journal.sqlite3` | `237568, 1792449777, 3714183` | **identical** |
| `dawncad.sqlite3` | `131072, 1792402275, 3457516` | **identical** |

A background watcher polled both directories every 0.5 s across the full test
run: **357 polls**, the watcher log contains exactly two distinct `stat`
lines and both are the baseline (no mtime change even momentarily), and the
hit log is empty — **0 occurrences** of any `-shm` or `-wal` name.

All suites are green: **2473 passed, 1 skipped** (the skip is the live
Solid Edge test, which needs Windows).

### What is still open

- The **normal** Studio CLI resolves its data directory from the
  environment when `--data-dir` is absent. The precedence is now the
  documented one — `--data-dir` > `DAWN_CAD_STUDIO_DATA_DIR` >
  `DAWN_CAD_AGENT_DATA_DIR/studio` > `$XDG_DATA_HOME/dawn-cad-agent/studio` >
  `$HOME/.local/share/dawn-cad-agent/studio` > `$TMPDIR/dawn-cad-studio` — and it
  is implemented identically in the native service and in the Python
  reference. `DAWN_CAD_STUDIO_DATA_DIR` is no longer ignored: it is the studio
  directory itself and it wins over every lower row.
- The **launch tests** (`backend/crates/dawn-cad-studio/tests/cli_launch.rs`)
  start the backend with an explicit temporary `--data-dir` **and** a
  temporary `HOME`, and they assert that the launch banner names that
  temporary directory and never `.local/share/dawn-cad-agent`.
- The adapter suites (`adapters/freecad`, `adapters/solidedge`,
  `adapters/solidedge-bridge`) have their own roots and do not load the
  repository's `conftest.py`. They do not reference the Dawn CAD data directory
  at all, and the watcher confirms they never touched it — but their
  isolation is a property of their own code, not of a shared fixture.

## Testing procedure

The product is the **native `dawn-cad-studio` HTTP service**. The honest test
procedure:

1. **Build and start the service.**

   ```bash
   cd backend
   cargo build --release -p dawn-cad-studio --locked
   cd ..
   export DAWN_CAD_STUDIO_TOKEN=devtoken-0123456789abcdef
   backend/target/release/dawn-cad-studio \
     --host 127.0.0.1 --port 8765 \
     --data-dir /tmp/dawn-cad-studio-data
   curl -fsS http://127.0.0.1:8765/api/studio/health
   ```

   Expect `{"status":"ok"}` with `design_available: true` and
   `step_available: true`. **No worker, no Python and no virtualenv are
   needed.**

2. **The Python reference server (the parity oracle).** It serves the same
   public API without the Rust service in front:

   ```bash
   export DAWN_CAD_STUDIO_TOKEN=devtoken-0123456789abcdef
   PYTHONPATH=src .venv/bin/python -m dawn_cad_agent.studio \
     --host 127.0.0.1 --port 8765 --data-dir /tmp/dawn-cad-studio-data
   curl -fsS http://127.0.0.1:8765/api/studio/health
   ```

   Expect `{"status":"ok"}`. The differential harnesses drive this server
   directly.

3. **The development worker fallback.** Only if you are deliberately
   comparing the native backend against the Python worker:

   ```bash
   export DAWN_CAD_STUDIO_GEOMETRY_WORKER="[\"$PWD/.venv/bin/python\",\"-m\",\"dawn_cad_agent.studio\",\"--worker\"]"
   backend/target/release/dawn-cad-studio \
     --host 127.0.0.1 --port 8765 \
     --data-dir /tmp/dawn-cad-studio-data
   ```

   The health document then carries a `geometry_worker` block with
   `state: "ready"`. The provider probe must answer the three providers
   with a live version or a live reason. The launch token must be
   **16–128 characters**; a shorter one refuses startup with
   *"the studio token must be between 16 and 128 characters"*.

4. **Adversarial posture.** From a second host, attempt cross-origin
   requests to `http://127.0.0.1:8765/` and confirm the backend rejects
   them. Attempt a request with a wrong token and confirm a 401. Attempt a
   body larger than the configured cap and confirm a 413. Attempt a request
   with `provider: "openai"` and no `OPENAI_API_KEY` set; confirm the
   backend refuses. Attempt a request with `allow_remote: false` and
   `provider: "openai"`; the backend confirms the consent field is required.
   Kill the development worker mid-session (only reachable when
   `DAWN_CAD_STUDIO_GEOMETRY_WORKER` named one) and confirm that the geometry
   routes answer `503 geometry_worker_unavailable`, that the chat and
   settings routes keep working, and that **no** measurement or mesh is
   served while it is down.

### The test suites behind these claims

Run from the repository root:

| Command | What it proves |
|---|---|
| `.venv/bin/python -m pytest tests -q` | the whole Python suite (unit, security, integration), with the data-isolation fixture active |
| `.venv/bin/python -m pytest tests/unit -q` | the Python studio, the design turns, the providers and the API error handler |
| `.venv/bin/python -m pytest tests/security -q` | the boundary gates (Host, Origin, bearer, body limit) |
| `.venv/bin/python -m pytest tests/unit/studio_design/test_cad_providers_freecad.py -q` | the real FreeCAD provider against the frozen 28-case corpus |
| `cd adapters/freecad && <repo>/.venv/bin/python -m pytest tests -q` | the FreeCAD adapter |
| `cd adapters/solidedge-bridge && <repo>/.venv/bin/python -m pytest tests -q` | the Solid Edge bridge |
| `cd adapters/solidedge && <repo>/.venv/bin/python -m pytest tests -q` | the Solid Edge adapter |
| `cd backend && cargo test --workspace --locked --release` | the accepted root-workspace crates |
| `cd backend && cargo test -p dawn-cad-studio --no-fail-fast` | the native Studio service |
| `cd backend/crates/dawn-cad && cargo test --locked --release` | the native OpenCascade adapter |
| `cd backend/crates/dawn-cad-studio-journal && cargo test --locked --release` | the native session journal |
| `cd backend/crates/dawn-cad-providers && cargo test --locked --release` | the CAD provider connections |
| `cd backend && ../.venv/bin/python crates/dawn-cad-studio/tests/worker_differential.py` | the native service against the live Python reference |
| `crates/dawn-cad-studio/tests/python_differential.py` | the native service against the live Python server |
| `crates/dawn-cad-studio/tests/python_provider_dto_oracle.py` | the provider DTOs |
| `crates/dawn-cad-studio/tests/replay_binary_corpus.py` | the frozen corpus against the release binary |
| `.venv/bin/python backend/compat/self_check.py` | the corpus is reproducible and matches the checked-in files |

### The frozen corpus is not all contract

The compatibility corpus was regenerated and now holds **56 Studio cases**
over **15 Studio routes** (it held 48 over 9). Eight of the new cases cover
the design, journal and CAD-provider routes. **Four of them are not
reproducible byte for byte by a replay**, and the corpus says so in its own
metadata:

| Case | Why a replay cannot match it |
|---|---|
| `studio.cad_providers` | The recorded body is **this host's CAD-provider probe at generation time**. It recorded FreeCAD as unavailable with a 245-character reason (FreeCAD could not create its runtime directory in the generator's environment); on a host where FreeCAD works the same document is a different length. The corpus marks the case `body_deterministic: true`, which is **wrong** — it is host evidence. |
| `studio.design.l_bracket` | `body_deterministic: false`. The STEP export embeds the wall clock of the write, so `$.artifacts.step_sha256` and the `$.journal_head` that binds it change on every run. |
| `studio.journal.page` | `body_deterministic: false`. The page is a **session** record: it contains the events the earlier cases of the same generation run produced. |
| `studio.journal.verify` | `body_deterministic: false`. The chain head binds the STEP artifact digest. |

`crates/dawn-cad-studio/tests/replay_binary_corpus.py` therefore normalises the
corpus' **own declared volatile paths** and the native identity, and
reports **56 cases with 0 mismatches**: `exact: 50`, `fields: 4` (the
declared volatile paths, of which one — `studio.cad_providers` — is host
evidence compared against the current host's probe), `step structural: 2`
(a real ISO 10303-21 solid compared structurally, not byte for byte) and
`skipped: 2` (the two cases that need the 16 384-byte library body-limit
configuration and are covered by `corpus_fixture`). That replay ran against
The corpus was regenerated on 2026-11-03 for the UI removal to
`c6b4b2fcb71226d5ea7ec9f6af23bfd2af75de86d51c693c82a9feef0b370dbd`, the value `backend/crates/dawn-cad-studio/tests/corpus_fixture.rs` pins
now: the three static-file cases were removed and the remaining cases kept
their bytes.

**What this does not mean.** A host-dependent record is still not a
contract: the `studio.cad_providers` case records the CAD-provider probe
of the machine that generated the corpus, and a different host answers
differently. The normalisation makes the harness honest about that; it does
not turn the record into a portable expectation. The analysis is in
[rust-migration-status.md §5.7](rust-migration-status.md).

### What this wave did not test

- The core agent runtime is ported and accepted in its own right, and
  `dawn-cad-agent serve` in `dawn-cad-cli` launches `dawn-cad-api-server`, but
  the core agent runtime is not composed into the Studio service. The full
  per-module status is in [rust-migration-status.md](rust-migration-status.md).
- The wave did **not** build with Solid Edge on any host. The bridge,
  the protocol client and the lowering are fixture-tested only, and the
  bridge needs a **Windows host**.
- The wave did **not** compile the studio crate for Windows:
  `ring`'s build script needs `x86_64-w64-mingw32-gcc`, which is not
  installed on the development host. **MinGW for the Windows checks is a
  pending dependency**, and the `windows-check` cell has not filed a
  report, so no Windows compile or runtime claim is made for the studio
  crate. The other crates' Windows checks stand as their cell reports
  record them.
- The wave did **not** run a real FreeCAD on Python 3.11–3.13. The only
  *real* FreeCAD exercised here is the host's **1.1.4 on Python 3.14.8**;
  the `cp311`–`cp313` adapter imports were proven with matching CPython
  builds. An unsupported Python is reported as provider-**unavailable**
  with its exact version, never as a crash.
- The wave did **not** run the studio against a real analysis
  product. The integration rows remain honest placeholders, and the
  studio holds no solver automation.
- The wave did **not** run a **real subscription CLI**. Every CLI test
  drives a fake executable: the argv, the prompt-on-stdin, the sanitized
  environment, the private working directory, the budget, the process-tree
  kill and the `PATHEXT`/`.cmd` resolution are proven against fakes and
  against the pure resolution functions — never against a signed-in
  `claude`, `codex` or `opencode`.
- The wave did **not** execute the Windows-only CLI paths. The `.cmd`
  shim resolution and the `taskkill /T /F` tree kill are type-checked
  against the `x86_64-pc-windows-msvc` target and nothing more.
- The wave did **not** implement app orchestration; the studio produces a
  neutral handoff only. The subscription CLIs are used as **chat
  providers**, with every tool denied.
- The wave ran **no benchmark**, so no speed, memory or readiness number
  is claimed anywhere in these documents.
- The wave did **not** execute the **Windows** FreeCAD kill. The cancelled
  build is terminated through `dawn_cad_process`'s supervisor; the Windows
  path is type-checked against the `x86_64-pc-windows-msvc` target by the
  runtime-fixes cell, and **no Windows host ran it**.
- The wave did **not** rebuild a **500-step** FreeCAD design after the
  cancellation landed. The live cancellation experiment used a real
  FreeCAD part on this host; the 500-step timing (1 009.5 s idle) is the
  design-budget cell's measurement, which is what sized the 1 800 s build
  deadline the backend now publishes.
- The wave did **not** exercise the **Python reference's** cancellation,
  because it has none: the reference's `/design` route is synchronous in
  the FastAPI thread pool and cannot be dropped by the event loop. The
  cancellation is native-only, and the native service is the shipped path.

## What changes would close these gaps

The next wave that addresses one of these items must update this
document with the new evidence and reference the test command. Do
not silently change a "no" into a "yes" in this file.
