# Dawn CAD

> Status: **preview**. This document states what the Studio backend actually
> builds and measures today, and the limits a client must understand before
> trusting any number.
>
> **Current state (2026-11-03).** The desktop UI was removed. What remains
> is the **Rust-only** `dawn-cad-studio` HTTP service (ADR-0010 phase 2) and its
> **development-only Python reference**; the geometry comes from the **real
> OpenCascade 7.9.3** through the `dawn-cad` adapter. The Python geometry
> worker survives as a **development-only opt-in** and as the differential
> oracle. The removed UI's look and feel is recorded in
> [ui-design-dna.md](ui-design-dna.md).
>
> Read with: [studio-providers.md](studio-providers.md) (language-model
> providers), [cad-providers.md](cad-providers.md) (CAD providers) and
> [studio-limitations.md](studio-limitations.md) (the honesty sheet).

## What Dawn CAD is

Dawn CAD is a **chat-first Mechanical Engineering Agent** exposed as a
loopback HTTP API. The user describes a part in chat; the studio turns that
description into a `ConstructionScript`, hands it to a **CAD provider** that
builds and measures the model, and returns the result with a section cut,
hidden-line views and a hash-chained session ledger.

Every returned number was measured by the provider that built the model, and
every stamp is backed by a real backend answer.

The studio is a **local-first, single-user service**. It runs on loopback
only, talks to no host unless the operator explicitly picks a remote
language-model provider, and stores nothing outside its own data directory.

## How it is put together

The boundary between the HTTP surface and the geometry is deliberate:

1. **The native Studio service** (`backend/crates/dawn-cad-studio/`) owns the
   HTTP boundary (Host / Origin / bearer / body-limit gates), the settings
   and token stores, the chat providers, the CAD-provider routing **and the
   geometry**.
2. **The Python reference server** (`python -m dawn_cad_agent.studio`) serves
   the same public API for parity tests.

The service computes its own geometry, through the **real OpenCascade
7.9.3**. `dawn-cad` owns one narrow C++ adapter (`src/ffi/adapter.cpp`) that
**calls** the OCCT SDK and never rewrites it; `dawn-cad-providers` owns the
CAD provider **connections** (`FreeCADCmd` out of process, the Solid Edge
loopback bridge); `dawn-cad-design-intent` owns the intent contract and the
strict prompt parser; and `dawn-cad-studio-journal` owns the hash-chained session
journal and the content-addressed artifact store. The geometry is never
re-implemented in Rust.

The **Python geometry worker** (`python -m dawn_cad_agent.studio --worker`)
still exists in the tree, but it is **not a product layer any more**: it is a
**development-only fallback** that the service starts **only** when
`DAWN_CAD_STUDIO_GEOMETRY_WORKER` names one.

The **Python reference server** (`python -m dawn_cad_agent.studio`) is the parity
oracle: it serves the same public API without the Rust service in front. It
is what the differential harnesses compare against. See [The native Studio
service and the worker fallback](#the-native-studio-service-and-the-worker-fallback).

The desktop UI was removed on 2026-11-03. Its look and feel is recorded in
[ui-design-dna.md](ui-design-dna.md); nothing in the service depends on a
renderer.

## Design turns

A chat turn can now produce a real, measured, journaled part.

```
chat prompt ──► DesignIntent (template call, or a raw ConstructionScript
                  plus DECLARED tolerances and material)
                  │  validated; an invalid intent is an explicit error turn
                  ▼
              CAD provider builds the model and reports ITS OWN properties
                  ▼
              checks: declared envelope vs the provider's measurement
                  ▼
              the provider's STEP is stored (sha256) and imported by
              OpenCascade for DISPLAY ONLY (mesh, HLR views, section)
                  ▼
              the session journal records the turn, the build, the
              artefacts and the measurement, with chain digests
                  ▼
              the response: the measured table, the check rows, the drawing,
              the section and the journal ledger
```

The display view is a separate statement from the measurer. The rendering
contract says `view: OpenCascade import (view-only) of the FreeCAD STEP` —
or of the Solid Edge STEP, or of the OpenCascade (opt-in) STEP — **for every
provider**. The rendered geometry is always the OpenCascade *import* of the
provider's STEP; the label never claims that the OpenCascade kernel built
the geometry the operator is looking at.

The local helper is a **strict parser**: it reads the prompt into a
declared intent, and when a value is missing it asks for exactly that value
("`Local helper. I can draft a L-bracket, but I need these declared
values: …`"). It never guesses a dimension. With a remote provider the
DesignIntent JSON Schema is added to the prompt, the reply is validated,
and **one** repair round-trip is allowed before the turn fails honestly.

The studio also refuses to build a design from an *unparseable* prompt: the
answer asks for the missing values and no design is compiled.

### Editing a stored design

A design turn can revise a stored design instead of drafting a new part
(ADR-0012). The request carries `base_design_id` — a design id the backend
already holds — and optionally `focus`, the one feature the request is about
(at most 1 024 characters). The backend reads the design's stored canonical
script from the artifact store, puts it into the prompt it builds for the
model, and the model is asked for the **complete** revised DesignIntent with
everything the request does not change left alone. The result is a **new**
design with its own id and its own measurement; the base design is never
mutated. The prompt limit of 4 096 characters still covers the operator's text
only, because the script never travels through the request.

The route refuses an edit turn before any model call: `focus` without a base
design is `400 focus_requires_base_design`, a base design without a CAD target
is `400 edit_requires_design_turn`, the `local` provider is
`400 edit_requires_model`, and an id the store does not hold is
`404 design_not_found`. The same validation repair and build repair the draft
turns use carry the base design too, so a repair never revises a part it can no
longer see.

Every chat response carries `usage`: `{input_tokens, output_tokens}` summed
over the model calls of that turn, or `null` when no provider reported a
count. The studio never estimates a token. The journal's `chat.turn` event
records `base_design_id` and `focus_chars` (the length, never the text) and the
usage when it was reported, under the same hash chain as every other event.

## Design checks and limits

Everything in this section is enforced by the code, and every number is a
measured or a configured value — never an estimate.

### The whole-design budget

| bound | value | where it is enforced |
|---|---|---|
| components per script | **64** | the construction contract |
| steps per component | **500** | the construction contract |
| **steps in the whole script** | **500** | the construction contract: the steps of every component **plus** the assembly steps |
| assembly steps | 16 | the construction contract |
| Solid Edge parts | **8** | the bridge wire cap |

A script with 500 steps is accepted and a script with 501 is refused, with
the message `a script may use at most 500 steps in total; this one uses
501`. The same budget is stated to the model in the design instruction, so
the model knows the number it may spend.

**Solid Edge refuses more than 8 parts.** The bridge protocol caps a
procedure at 8 parts, so a script that compiles to more is refused before
it reaches the bridge: `the script has 9 components; the wire cap is 8
parts`. The protocol's 600-operation cap is kept as a second line of
defence, but a contract-valid script cannot reach it: with at most 8 parts
and at most 500 steps the maximum is 543 operations. **The parts cap is
the real Solid Edge limit**, and it is much lower than the script budget.

### The build deadline, and what a big build costs

| item | value |
|---|---|
| FreeCAD provider wall time | **1 800 s** by default (up to 3 600 s) |
| FreeCAD adapter deadline | **1 800 s** |
| OpenCascade compile budget | **60 s** |

Measured on FreeCAD 1.1.4 with the real `FreeCADCmd`:

| design | steps | pockets | wall time |
|---|---:|---:|---|
| a 200 × 200 × 5 plate with a 10 × 10 grid of Ø3 holes | 202 | 100 | **58.8 s** in the provider, **59.8 s** through the Studio |
| the same plate with 3 holes off the plate | 202 | 100 | ≈ 57 s |
| a 2 000 × 2 000 × 5 plate with 249 Ø6 holes | 500 | 249 | **1 009.5 s (16.8 min)** idle, **1 250 s (20.8 min)** under load |

So a **500-step FreeCAD build takes roughly 17–21 minutes**. The 1 800 s
deadline covers it with margin when the host is idle and with less when it
is loaded, but it is not a pleasant chat turn. The cost is superlinear in
the number of pockets (100 pockets ≈ 59 s, 249 pockets ≈ 1 009 s), because
every pocket recomputes the body to measure what it removed. The
OpenCascade path is far quicker: the same 100-hole plate builds through the
Studio in **3.2 s** (2.5 s of compile time), and the 500-step plate
compiles in **16.9 s**.

### The check rows

A build's `checks[]` are computed from the provider's own facts. Their
ids are:

| id | when it appears | expected | measured |
|---|---|---|---|
| `brep_valid` | always | `true` | the provider's B-Rep validity |
| `single_solid` | when the script expects exactly one solid | `1` | the provider's solid count |
| `solid_count` | when the script expects more than one solid | the script's solid count | the provider's solid count |
| `envelope_x`, `envelope_y`, `envelope_z` | when the intent declares an envelope | the declared bounds on that axis | the measured bounds on that axis |
| `cuts_effective` | **only when a cut removed no material** | the number of pocket steps in the script | the number of pockets that removed material |

`cuts_effective` has tolerance `0.0` and unit `cut`, and it is the row
that makes a design with a dead cut **`verified: false`**. It is
**appended only for that failure**, so a passing design keeps its exact
check list and its exact digest.

### The cut rules

**The same-plane pocket rule.** A pocket cuts into material that its own
component already has at that step, and the pocket's sketch plane must be
the plane of the sketch that produced the current solid. A script that
breaks the rule is refused before any build is attempted, with

```
component '<name>': pocket at step index <i> on <PLANE> over a <SOLID_PLANE> solid
```

as a `422 invalid_request` detail.

**The per-pocket warning.** A cut that removes no material is reported,
never claimed as a removal. FreeCAD measures the feature's volume before
and after the pocket; OpenCascade compares the solid's volume before and
after the cut. The warning names the component, the step index and the
plane:

```
component '<name>': pocket at step index <i> on <PLANE> removed no material
```

The warning list in the response is bounded to **16** entries — the first
14 verbatim, then at most two summary lines
(`… and 486 more pockets removed no material`, `… and 5 more warnings`) —
but the **exact** number of ineffective cuts is preserved, so
`cuts_effective` stays exact even for a 500-pocket design.

### One repair round per turn

A design turn spends **at most one repair call in total**, and that one
call is **shared** by the two ways a turn can go wrong:

| what went wrong | is the repair spent? |
|---|---|
| the reply did not validate as a DesignIntent | yes — the **validation** repair |
| the design built but did not verify, or the builder refused the script | yes — the **build** repair |
| the CAD provider is not available on this host | no |
| the host has no native kernel | no |
| no CAD target was chosen | no |
| the design built and verified | no |

The **validation** repair prompt carries: the full design instruction, the
full DesignIntent JSON Schema, **the model's own previous JSON block**,
the validation error (bounded to 512 characters), a schema excerpt for the
failing field (bounded to 700 characters) and the user's request,
unchanged. The model therefore sees exactly what it wrote before, not a
summary of it.

The **build** repair prompt carries: the same instruction, the build
feedback (the failed check rows, the provider's warnings and the refusal),
the script the model sent (bounded to 200 000 characters) and the user's
request.

If the repair call itself fails, the **first build is kept** and the turn
still answers `200` with the honest reason (`the repair attempt failed:
provider_timeout.`). A turn never claims a verification its design does
not carry.

### The reply and the design are read from different places

The **displayed** reply text is bounded to **4 096 characters**. The
**design** is extracted from the **full** reply, so a long script is never
cut in the middle of its JSON: a reply of more than 6 000 characters with
a 100-pocket design still builds, and the text the operator reads has the
design block removed.

## Downloading what a design stored

A design stores its files in the content-addressed store under the studio
data directory. The **download route** serves those exact bytes:

```
GET /api/studio/design/{design_id}/artifact/{kind}
```

`kind` is an exact allow-list of four names — `script`, `step`, `fcstd`,
`stl` — and **only the kinds that design actually stored** can be
downloaded. A kind the design did not store is a `404 artifact_not_found`
with the detail `design_id=<id>; kind=<kind>`.

| what | value |
|---|---|
| `design_id` | a 64-character lowercase hex sha256; anything else is `422 invalid_request` |
| an unknown `kind` | `422 invalid_request`, and the detail names the four allowed kinds |
| a kind the design did not store | `404 artifact_not_found` |
| a stored object above **64 MiB** | `413 artifact_too_large` |
| a stored object that does not hash to its journalled digest | `500 artifact_digest_mismatch` — a refusal, not a download |
| no bearer | `401` (the route carries its own bearer gate, like `/drawing` and `/journal`) |

**The bytes are the stored bytes.** The service reads the object out of the
store, re-hashes it, compares it with the sha256 the journal recorded, and
refuses the download on a mismatch — so a download can never hand over a
file that is not the file the design was measured with. The bytes are never
re-exported from the model.

The response headers are:

| header | value |
|---|---|
| `content-type` | `application/json` (script), `application/step` (step), `model/stl` (stl), `application/octet-stream` (the native document) |
| `content-disposition` | `attachment; filename="<label-slug>-<digest8>.<ext>"` |
| `x-studio-design-id` | the design the bytes belong to |
| `x-studio-digest` | the sha256 the bytes hash to |
| `x-studio-artifact-kind` | the kind that was served |

The **filename** is the design's label, slugged: ASCII alphanumerics are
lowercased, every other run of characters becomes a single `-`, the result
is bounded to **40 characters**, and a label with no usable character
becomes `dawn-cad-studio`. The extension follows the kind — `json`, `step`,
`stl`, and `FCStd` for the provider's own native document. A hostile label
cannot escape the filename: the slug keeps it to a bounded, alphanumeric
name.

The **UI** offers the download next to every digest chip: the **design
card** in the chat panel (the script chip, the STEP chip and the provider's
native chip) and the **export panel** (the same three chips). Each button
saves the bytes under the backend's own `content-disposition` filename and
writes a receipt into the local ledger (`Saved <filename>`, plus the byte
count and the first eight characters of the digest). A refusal is shown
verbatim as `code: message`.

Two honest notes. The **`stl`** kind exists in the route, but the studio
only stores an STL when the design was exported as one, and the chat and
export panels offer no STL chip — an STL download is an API call today.
And the **native chip** offers a button only when the provider's format is
one the route can serve: a FreeCAD design offers `fcstd`, a provider whose
native format is `stp` or `step` offers the STEP download, and a provider
with an unknown native format offers no button rather than a broken one.

## Cancelling a turn

The Cancel button in the chat panel aborts the browser's request. The
backend's request future is dropped with it, and the native service turns
that drop into a real stop:

* A **cancellation token** is created for the design turn and checked at
  every **phase boundary**: validation → intent, probe → build request,
  build → import, import → measure/journal, and again before each
  `artifact.stored` / `design.*` event of the post-build record.
* The **FreeCAD build is killed**, not asked to stop: the provider's own
  process group is terminated, and the killed build is reported as a
  *cancellation*, never as a "build refused".
* The **in-process OpenCascade build cannot be interrupted mid-operation**:
  the token is honoured at the next phase boundary, so the worst case is
  one **60 s** compile that finishes before the turn stops. The FreeCAD
  build is the long case (up to 1 800 s), and that one dies promptly.
* The **subscription CLI** turns die with their **whole process group** —
  `SIGKILL` to the group on Unix, `taskkill /T /F` on Windows — because
  the guard that owns the group is dropped with the request future. See
  [studio-providers.md](studio-providers.md#the-180-s-budget-and-killing-the-whole-process-tree).
* The **journal** records **exactly one** `design.cancelled` event, with
  the design id and a bounded reason and nothing else — no prompt, no
  credential, no provider output. The reason is the honest one
  (`the client disconnected, so the design turn stopped`, or the
  provider's `the FreeCAD build was cancelled; the FreeCADCmd process group
  was stopped`). **No later `design.*`, `provider.build.*`,
  `artifact.stored` or `chat.turn` event is written**, so a cancelled turn
  is never journaled as a design.
* The service's own refusal for a cancelled turn is a `499
  design_cancelled` — *"the client closed the request, so the design turn
  was stopped"*. The client that closed the request is, of course, the one
  that will not read it.

The UI says exactly that: the turn line reads `Cancelled — the backend
stopped the turn.` and the local ledger records `Turn cancelled — the
backend stopped it`. A timeout is still a timeout and is reported as one.

**The Python reference cannot cancel a running build.** Its `/design`
route is synchronous inside the FastAPI thread pool, and the event loop
cannot drop a thread, so a disconnected client does not stop that build.
The reference says so in its own `DesignService.design` docstring rather
than pretending a cancelled turn stopped. The **native Rust service is the
shipped path**, and the cancellation described above is native-only.

## The journal, the ledger, and the two stamps

The studio keeps its **own** SQLite journal and artifact store under the
studio data directory. It shares no state with the core `DawnCadApplication`;
it reuses only the chain and artifact libraries. The journal is the single
writer of its own file, so there are never two writers on one chain. The
journal is **native** now (`dawn-cad-studio-journal`): the same hash-chained
SQLite file, the same rows and the same chain digests as the Python
journal, which can still open and extend it.

The **ledger** on the right is a real table:

```
SEQ | UTC | TYPE | MESSAGE | DIGEST | CHAIN
```

* `SEQ` is the backend sequence; a local UI row has none and shows `—`.
* `TYPE` is the backend event type (`design.intent`, `provider.build.*`,
  `artifact.stored`, `view.imported`, `chat.turn`, …) or the local tag
  (`[PREVIEW]`, `[CHAT]`, `[EXPORT]`, `[TOOL]`, `[BRIDGE]`, `[SYSTEM]`).
* `DIGEST` is cut to eight characters with a copy button that copies the
  **full** digest.
* `CHAIN` is `local` for a UI row, `ok` for an event the chain covers,
  `broken` for one it does not, and `—` while nothing has been verified.

The poller reads the journal in bounded pages: **1 s** while a turn is
running, **5 s** while idle, paused entirely while the document is hidden,
with an exponential backoff (1 s → 30 s) when the backend fails.

### When the two stamps appear

| Stamp | Appears when | Never when |
|---|---|---|
| **`B-Rep Verified`** | the design's `verified` is `true` — every check passed, i.e. the provider's measurement agrees with the declared envelope and the model is a valid solid of the expected count | a check failed, a check is `not_reported`, or there is no design |
| **`HASH-CHAIN OK`** | the backend's `/journal/verify` answered `ok: true` | the chain has not been verified, the chain is broken, or the poll failed |
| `CHAIN BROKEN @ n` | verification failed and the backend named the first bad sequence | — |
| `SESSION LOG` | nothing has been verified yet | — |

Neither stamp is derived from local state. A local row, a page, or a poll
failure never lights `HASH-CHAIN OK`; a failed check never lights
`B-Rep Verified`.

## The API contract

All routes live under `/api/studio`. The **Python reference surface is 16
route-methods**; the native service answers **18** (the same 16 plus the
ADR-0011 view-only import and the provider model catalog).

**All 18 are answered natively, in-process.** In the default build no route
is handed to a Python worker and no Python process runs at all:

| Route | Owner |
|---|---|
| `GET /health` | the HTTP boundary and the capability probe |
| `GET /integrations` | the integration registry |
| `GET /providers` | the chat provider rows |
| `GET /providers/{id}/models` | the provider model catalog (the live OpenRouter list, the static CLI alias lists) |
| `GET /settings`, `POST /settings` | the settings and token stores |
| `POST /chat` | the chat providers and the design turn |
| `POST /preview`, `POST /export`, `POST /handoff` | the analytic primitives (`dawn-cad-geometry`, `dawn-cad-step`) |
| `POST /design` | the native geometry backend |
| `GET /design/{id}/drawing`, `GET /design/{id}/section` | the native geometry backend (the OCCT hidden-line drawing and the exact-area section) |
| `GET /design/{id}/artifact/{kind}` | the native geometry backend (the stored script, STEP, native document or STL) |
| `GET /journal`, `GET /journal/verify` | the native journal |
| `GET /providers/cad` | the CAD provider connections |
| `POST /import` | the native view-only STEP import |

`POST /import` and `GET /providers/{id}/models` are the two **native-only**
routes: the ADR-0011 view-only STEP import and the model catalog exist on
the service, but the Python public server does not mount them. The
readiness scanner reports them as "native-only (allowed, not parity)" and
does not count them as a difference.

The native service covers the whole public route surface: the Python
reference's route-methods, plus the two native-only routes above. The
**geometry-backend seam** is answered by the **default** native build — the
supervised Python worker is a development opt-in.

Highlights:

- `GET /health` returns `{"status":"ok"}` plus the service, version,
  provider, integration and capability fields, the ADR-0009
  `design_available` flag, and the ADR-0010 `geometry_worker`
  `{state, version, design_available}` block. In the native build that
  block reports the **native** geometry backend (`state: "ready"`,
  `version: "7.9.3"`); it reports the Python worker only when the
  development fallback is in use.
- `GET /health` also publishes **`design_turn_budget_seconds`**: the
  backend's own worst-case design-turn wall time, computed from the real
  provider budgets as `2 × (180 s model call + 1 800 s build) = 3 960 s`
  (66 min). The Studio client derives its own deadline from it (the budget
  plus a 5-minute margin, with a 70-minute fallback), so the browser
  never pins a number the design budget can outgrow.
- `POST /chat` accepts `{provider, model, prompt, allow_remote}` plus the
  optional `cad_provider`, and returns `{text, provider, model, offline}`
  plus an optional `design` (the `DesignResult`) when the turn produced one.
- `POST /design` takes a `DesignIntent` **plus a required `provider`**.
  There is no default.
- `GET /providers/cad` reports each provider's live availability, version
  and reason.
- `GET /providers/{id}/models` answers the model catalog; see
  [studio-providers.md](studio-providers.md#the-model-catalog).
- `GET /design/{id}/artifact/{kind}` serves a design's stored bytes; see
  [Downloading what a design stored](#downloading-what-a-design-stored).

### Security posture

Every mutating route requires `Authorization: Bearer <token>`. The read-only
design, journal and CAD-provider routes carry their own bearer gate too. The
middleware order is the policy: security headers → loopback `Host` guard
(421) → body-size cap (413) → same-origin guard (403) → bearer (401) →
static → router. The STEP import route has its own, larger body cap (see
`DAWN_CAD_STEP_IMPORT_MAX_BYTES` below). The back door never raises the
geometry backend's ceiling; a refusal is forwarded unchanged.

## The native Studio service and the worker fallback

### What the native service owns

| Concern | Owner |
|---|---|
| The HTTP boundary, the Host/Origin/bearer/body gates | **Rust** (`dawn-cad-studio`) |
| `/health`, `/integrations`, `/providers`, `/settings`, `/chat` | **Rust** |
| CAD provider routing and the "never default to opencascade" rule | **Rust** |
| The settings and token stores | **Rust** |
| The construction compiler, the measurement, the hidden-line drawing, the exact-area section, the view-only STEP import | **Rust** — `dawn-cad`, one narrow C++ adapter over the real OCCT 7.9.3 |
| The strict intent parser and the part templates | **Rust** — `dawn-cad-design-intent` |
| The session journal and the artifact store | **Rust** — `dawn-cad-studio-journal` |
| The CAD provider **connections** (`FreeCADCmd`, the Solid Edge bridge) | **Rust** — `dawn-cad-providers` |
| The analytic primitive meshes and the analytic STEP writer | **Rust** — `dawn-cad-geometry`, `dawn-cad-step` (on the default path) |
| The **Python geometry worker** | **a development-only fallback** — it is not started unless `DAWN_CAD_STUDIO_GEOMETRY_WORKER` names one |

ADR-0010 keeps the geometry in the CAD kernel on purpose, and phase 2
reached it without rewriting the kernel: the measured numbers stay the ones
the tested OCCT code produces; Rust never fabricates a mesh, a STEP file, a
measurement, a design or a provider availability fact.

The two **declared** differences against the Python oracle are the identity
of the kernel binding (the native build links the **system OCCT 7.9.3**,
the Python oracle imports the `cadquery-ocp` binding **8.0.1.1**) and the
**display-mesh vertex order** (the same geometry, assembled in a different
order; the differential compares it by an order-independent fingerprint).
The geometry, the measurements, the checks, the drawing and the section are
identical. The full list is in
[rust-migration-status.md §4.8](rust-migration-status.md).

### Running it in development

Build the service:

```bash
cd backend
cargo build --release -p dawn-cad-studio --locked

cd ..
export DAWN_CAD_STUDIO_TOKEN=devtoken-0123456789abcdef      # 16–128 characters
backend/target/release/dawn-cad-studio \
  --host 127.0.0.1 --port 8765 \
  --data-dir /tmp/dawn-cad-studio-data
```

```bash
curl -fsS http://127.0.0.1:8765/api/studio/health
curl -fsS -H "Authorization: Bearer devtoken-0123456789abcdef" \
  http://127.0.0.1:8765/api/studio/providers/cad
```

**No worker, no Python and no virtualenv** are needed: the health document
must carry `design_available: true` and `step_available: true`, and the
provider probe must answer the three CAD providers with a live version or a
live reason.

The Python reference server alone (no Rust in the path) is still a
supported way to run the studio:

```bash
export DAWN_CAD_STUDIO_TOKEN=devtoken-0123456789abcdef
PYTHONPATH=src .venv/bin/python -m dawn_cad_agent.studio \
  --host 127.0.0.1 --port 8765 --data-dir /tmp/dawn-cad-studio-data
```

### The worker fallback

`DAWN_CAD_STUDIO_GEOMETRY_WORKER` names the development fallback. It is
**either** a JSON argv array:

```json
["/abs/path/python","-m","dawn_cad_agent.studio","--worker"]
```

**or** a single executable path, in which case the fixed arguments
`-m dawn_cad_agent.studio --worker` are appended. **Whitespace splitting is not
performed**: a value that names an executable *and* arguments is refused
with a clear message rather than silently re-parsed.

**The service starts no worker at all unless this variable names one**,
and there is **no development default** any more. An unset variable means
the native backend answers everything.

### `DAWN_CAD_STEP_IMPORT_MAX_BYTES`

The one STEP import ceiling, shared by the service and the worker.

| Value | Result |
|---|---|
| absent or blank | the 64 MiB default |
| an integer in `1 … 536 870 912` (1 B … 512 MiB) | that value |
| anything else | a startup refusal (exit 2) with the worker's own message |

The service resolves it **once, before anything is started**, enforces
it on the public import route, and hands the same number to the worker
process when the fallback is in use. Every other route keeps the shared
256 KiB Studio limit.

### The worker's token and the lifeline

These apply to the **development fallback** only.

* The worker token is **32 fresh random bytes** rendered as 64 hexadecimal
  characters, minted per launch.
* It is passed **only** through the `DAWN_CAD_WORKER_TOKEN` environment
  variable. It is never in `argv`, never in a URL, and never logged. The
  lifecycle test reads `/proc/<pid>/cmdline` and asserts that the token and
  the variable name are absent from it, and that the token is absent from
  the worker's stdout and stderr.
* `DAWN_CAD_WORKER_STDIN_LIFELINE=1` is set, so the worker stops when the front
  door closes its stdin: **a dead front door can never orphan a worker.**
* The worker binds `127.0.0.1:0`, listens before it announces itself, and
  prints exactly one readiness line:

  ```
  DAWN_CAD_WORKER_READY {"design_available":true,"port":54321,"version":"0.1.0"}
  ```

  Keys are sorted and the JSON is compact. `design_available` is true only
  when OCP is importable. The token is never printed.
* The worker enforces the token plus `Host: 127.0.0.1:<port>` and **refuses
  any `Origin` header** — it is never browser-facing.
* A worker that cannot start leaves the native routes working and the
  geometry routes answering `503 geometry_worker_unavailable`. A worker
  that dies is restarted with a capped exponential backoff (250 ms → 5 s).
  **No mesh, no STEP file and no measurement is ever fabricated while the
  worker is down.**

### The worker's internal route set

Internal, under `/internal/v1`, behind the worker's own gate stack
(Host → body size → Origin → bearer). This set belongs to the **fallback**
and to the Python reference server; the native service answers the public
routes itself:

`POST /preview`, `POST /export`, `POST /handoff`, `POST /design`,
`GET /design/{id}/drawing`, `GET /design/{id}/section`,
`GET /design/{id}/artifact/{kind}`, `POST /import`,
`GET /journal`, `GET /journal/verify`, `POST /journal/append`,
`POST /intent/parse`, `POST /intent/validate`, `GET /intent/schema`,
`GET /providers/cad`.

The worker mounts **no** `/api/studio/*` route, no settings route and no
credential route. It makes no language-model provider call; the only network
call it can make is the loopback Solid Edge bridge health probe, and only on
Windows.

## Honest capabilities

### What the studio really does

- **Chat-first engineering assistance** over a bounded text prompt, with a
  strict local parser for design intent and an explicit "I need these
  values" answer when something is missing.
- **Real, provider-measured geometry.** The volume, area, bounds and solid
  count were measured by the CAD provider that built the model.
- **A real drafting view.** The hidden-line drawing, the section cut and the
  imported 3D solid are kernel results, not client heuristics.
- **A hash-chained session journal** with artefact digests and a verifiable
  chain.
- **Neutral-file export** — STEP from the provider, STL for the primitives.

### What the studio does not claim

- **No FEA, no CFD, no solver.** See
  [studio-limitations.md](studio-limitations.md).
- **Tolerances are declared, not analysed.** A tolerance string is what the
  operator said. Dawn CAD computes no fit, no limit, no stack-up and no GD&T.
- **"B-Rep Verified" means exactly three things**: the provider's
  measurement agrees with the declared envelope, the model is a valid solid,
  and it has the expected solid count. It says nothing about strength,
  fatigue, or manufacturability.
- **No live Solid Edge build.** The bridge, the protocol client and the
  lowering are fixture-tested, and the bridge needs a **Windows host** and
  a licensed Solid Edge installation. See
  [cad-providers.md](cad-providers.md#solidedge-on-windows-the-bridge-live-proof-pending).
- **The preview is a perspective-camera mesh**, not an orthographic
  drafting view; the hidden-line drawing is a separate, measured artifact.
- **No arbitrary LLM code execution.** Prompts are returned as text. The
  studio never evaluates prompt text as Python, CSG, or any other
  instruction language.
- **The subscription CLIs are chat providers, not app orchestrators.** The
  studio runs Claude Code, Codex and OpenCode only to answer a chat turn,
  with every tool denied, a read-only sandbox where the CLI offers one, a
  sanitized environment and a private working directory. It does **not**
  drive other applications, editors or agent runtimes, and it never asks
  a CLI to touch the user's project. See
  [studio-providers.md](studio-providers.md#the-three-subscription-clis).
- **A subscription CLI's default model is not named.** The CLIs do not
  report which model they picked, so the studio says
  `Codex CLI default model (chosen by Codex)` instead of inventing a name.
  Pin a model in the picker to see it named in the reply.

## Primary sources

The integration and provider notes in this document are anchored to the
primary sources checked on October 18, 2026, plus the ADRs listed below.
The studio does not assert terms-of-service or eligibility claims
beyond what those sources state.

- ADR-0007 (FreeCAD adapter), ADR-0008 (Solid Edge bridge), ADR-0009
  (Studio design turns), ADR-0010 (Rust control plane / geometry worker),
  ADR-0011 (CAD provider model) and ADR-0012 (edit turns and reported token
  usage) — [adr/](adr/).
- `docs/construction-semantics.md` — the construction semantics the
  provider corpus is measured against.
- OpenCascade.js (WASM, not used):
  <https://github.com/donalffors/opencascade.js>.
- Solid Edge automation (older SDK):
  <https://support.industrysoftware.automation.siemens.com/trainings/se/106/api/ConnectingToSolidEdge.html>.
- AutoCAD .NET / ObjectARX:
  <https://help.autodesk.com/cloudhelp/2024/ENU/OARX-DevGuide-Managed/files/GUID-390A47DB-77AF-433A-994C-2AFBBE9996AE.htm>.
- Ansys PyMechanical:
  <https://mechanical.docs.pyansys.com/version/stable/architecture.html>.
- COMSOL API:
  <https://doc.comsol.com/6.3/doc.com.comsol.help.comsol/comsol_api_intro.46.01.html>.
- OpenRouter chat completions:
  <https://openrouter.ai/docs/api/api-reference/chat/send-chat-completion-request>.
- Codex CLI authentication:
  <https://learn.chatgpt.com/docs/auth> (redirect target of
  <https://developers.openai.com/codex/auth>).
