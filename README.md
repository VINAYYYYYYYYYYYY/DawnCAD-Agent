# Dawn CAD Agent

Local-first engineering design agent with a hardened Python core, an
optional FreeCAD tool adapter, a native Rust Studio HTTP service and a
desktop UI.

The Dawn CAD desktop client lives in [`ui/`](ui/): a React 19 +
TypeScript frontend built with Vite, wrapped by an Electron shell
(`ui/shell/`) and packaged from `ui/packaging/`. The Rust service can serve
the built client itself with `--static-dist ui/dist`; the Electron shell
starts its own backend and supplies the loopback base URL and token.

## Architecture

The native Rust Studio service (`backend/crates/dawn-cad-studio`) owns the HTTP
boundary, the settings and token stores, the chat providers **and the
geometry**. The geometry comes from the **real OpenCascade 7.9.3**, called
through one narrow C++ adapter (`backend/crates/dawn-cad/src/ffi/adapter.cpp`)
that never rewrites the kernel.

The Python tree (`src/dawn_cad_agent/`, including the Python Studio reference
server and the `cadquery-ocp` bindings) is the **development-only
reference**: it is the parity oracle the differential harnesses compare the
Rust backend against, and the optional fallback geometry worker. It is
**not** the product runtime.

Dawn CAD's agent is chat-first. A chat turn captures the engineering
intent, and a CAD tool builds the design. The conversation is the centre of
the screen; a drawing appears only after a CAD tool has built something, and
setup/developer data (journal, providers, sliders) stays behind on-demand
panels. [docs/ui-design-dna.md](docs/ui-design-dna.md) records the visual
language the UI follows.

## Chat-first agent with a geometry backend

The service is a single HTTP surface with cooperating capabilities:

1. **Agent chat.** The conversational surface is where engineering intent is
   captured and reasoned about: part sizing, geometry and tolerance
   discussion, workflow planning, and the choice of an external CAD/CAE suite
   to hand off to. Chat is a text surface. It never evaluates prompt text as
   code, and it never fabricates analysis results (see the honesty disclaimer
   below).
2. **OpenCascade geometry, estimation and neutral-file handoff.** The
   backend builds parametric geometry from agreed dimensions, reports a
   nominal bounding envelope and nominal analytical volume and surface-area
   estimates, produces meshes for a client to render, and exports neutral
   files.

### Nominal geometry estimates

For the active primitive the service presents nominal analytical estimates
derived from the same validated parameters the preview mesh uses:

| Estimate | Units |
|---|---|
| Volume | `mm³` and `cm³` |
| Surface area | `mm²` and `cm²` |
| Bounding envelope (width × height × depth) | `mm` |
| Envelope volume | `mm³` |

These are closed-form, ideal-primitive values — a sizing aid, not an
analysis result. The bounding envelope is the axis-aligned extent of the
mesh, and the server re-derives it from the mesh it returns (`GET`/`POST`
preview responses carry `bounds`, the mesh, and the engine name). Exact
B-rep mass properties (`volume` / `area`) are confirmed through OpenCascade's
`BRepGProp` when the `[geometry]` extra is installed. The estimates never
replace a solver: they are not stresses, displacements, factors of safety,
or certification.

See [docs/studio.md](docs/studio.md) for the service and estimation details,
and [docs/studio-limitations.md](docs/studio-limitations.md) for the precise
limits of every number the studio reports.

## Repository layout

| Path | What lives there |
|---|---|
| `src/dawn_cad_agent/` | Core agent (kernel, domains, persistence, API, CLI) and the **development-only** Python Studio reference |
| `backend/crates/` | The native Rust runtime: `dawn-cad-studio` (the Studio HTTP service), `dawn-cad` (the OpenCascade adapter), `dawn-cad-providers`, `dawn-cad-design-intent`, `dawn-cad-studio-journal` |
| `ui/` | The React/TypeScript Studio client, the Electron shell (`ui/shell/`) and the Linux packaging (`ui/packaging/`) |
| `adapters/freecad/` | Optional FreeCAD adapter (separate distribution) |
| `tests/` | Core test suite |
| `docs/` | Product documentation |
| `.github/workflows/` | CI (backend and Python tests only, no API/credentials) |

## Quick start

### Core agent

```bash
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev,serve]"
uvicorn app:app --factory --app-dir src/dawn_cad_agent/api --host 127.0.0.1 --port 8765
```

### Dawn CAD backend (developer mode) — the native Rust service

```bash
cd backend
cargo build --release -p dawn-cad-studio --locked
cd ..

export DAWN_CAD_STUDIO_TOKEN=devtoken-0123456789abcdef     # 16–128 characters
backend/target/release/dawn-cad-studio \
  --host 127.0.0.1 --port 8765 \
  --data-dir /tmp/dawn-cad-studio-data
```

### Dawn CAD desktop UI

The client talks to the loopback service through `/api/studio`; the Electron
shell starts the backend and supplies the base URL and token. For a browser
build, build the UI and let the backend serve it:

```bash
cd ui
npm install
npm run build                 # typechecks, then writes ui/dist
cd ..
backend/target/release/dawn-cad-studio \
  --host 127.0.0.1 --port 8765 \
  --static-dist ui/dist
# open http://127.0.0.1:8765 and paste the token
```

For live development, `npm run dev` serves the client on `:5173` and proxies
`/api` to `DAWN_CAD_STUDIO_DEV_BACKEND` (`http://127.0.0.1:8765` by default).
`npm run desktop` launches the Electron shell against a development backend;
see [ui/shell/README.md](ui/shell/README.md).

### The Python Studio reference server (development only)

The Python reference server serves the same public API without the Rust
service in front. It is the **parity oracle** the differential harnesses
compare against — it is not the product runtime.

```bash
pip install -e ".[serve,geometry]"

DAWN_CAD_STUDIO_PYTHON="$PWD/.venv/bin/python" \
  python -m dawn_cad_agent.studio --host 127.0.0.1 --port 8765
```

## Documentation

- [docs/workspaces.md](docs/workspaces.md) — persistent model workspaces, reviewed agent proposals, parameter-edit previews, approval/rejection and model undo/redo.
- [docs/ui-design-dna.md](docs/ui-design-dna.md) — the visual language the Studio desktop UI follows (vibe and DNA).
- [docs/studio.md](docs/studio.md) — the Studio HTTP service and the OpenCascade geometry, estimation and handoff backend, with honest limits.
- [docs/studio-providers.md](docs/studio-providers.md) — provider story.
- [docs/studio-limitations.md](docs/studio-limitations.md) — limitations, engineering safety, nominal-estimate limits, testing.
- [docs/how-to-read.md](docs/how-to-read.md) — how to read the core code.
- [docs/architecture-report.md](docs/architecture-report.md) — full architecture report.
- [docs/adr/](docs/adr/) — architecture decision records.
- [docs/threat-model.md](docs/threat-model.md) — security threat model.
- [docs/verification-report.md](docs/verification-report.md) — verification claims and residual risks.

## Honesty disclaimer

Dawn CAD is a preview build. The native Rust Studio service and the
Python reference are honest about what they do and what they do not do:

- The agent chat is a text surface, not a code interpreter: prompts sent to
  any provider are returned as text and are never evaluated as Python, CSG,
  or any other instruction language.
- The geometry backend's volume, surface-area, and bounding-envelope figures
  are **nominal analytical estimates** of the ideal primitive, not solver
  output. They are not stresses, displacements, factors of safety, or
  certification, and no FEA/CFD result is ever fabricated.
- Dawn CAD talks to language models **only over HTTP with API keys**. The
  registry has 23 providers: OpenCode Go and Zen, Anthropic, OpenAI, Google
  Gemini, Amazon Bedrock, Vercel AI Gateway, OpenRouter, DeepSeek, xAI,
  Mistral, Groq, Azure OpenAI, Together, Fireworks, Cerebras, Moonshot, Z.ai,
  Qwen, MiniMax, plus Ollama and LM Studio on this machine (no key) and the
  offline deterministic helper. Every endpoint is fixed; local providers are
  loopback-only. Every route that leaves the machine needs the operator's
  `allow_remote` consent. The CLI routes (Claude Code, Codex, OpenCode CLI,
  `dsh`) were removed on 2026-11-10. See
  [docs/studio-providers.md](docs/studio-providers.md).
- Native vendor connectors (SOLIDWORKS, Solid Edge, AutoCAD, Fusion) are not
  implemented. The service reports each tool's status honestly and produces
  neutral-file handoffs (STL / STEP) where supported. There is no
  **commercial** CAD automation and no solver automation; the only geometry
  the service builds itself is the native OpenCascade path, and the Solid Edge
  bridge has never executed a build on any host.
- Analysis solvers (ANSYS Mechanical, Abaqus, COMSOL, Simcenter Nastran,
  Altair OptiStruct) are listed as representative target integrations, not as
  ranked top-five or evidence-backed market leaders.
- Exact STEP export in the native service uses the **native OpenCascade
  7.9.3** through the Rust `dawn-cad` adapter; the `cadquery-ocp` binding
  belongs to the **development-only Python reference**.

See [docs/studio-limitations.md](docs/studio-limitations.md) for the full
list and engineering safety guidance.

## License

The core is offered under the project's existing licence. The FreeCAD
adapter inherits FreeCAD's LGPL-2.0-only terms through its system dependency.
See the repository `LICENSE` if present.
