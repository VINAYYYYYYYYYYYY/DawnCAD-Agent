# Dawn CAD Agent

A chat-first mechanical design agent. You describe a part or an assembly in
chat, agree the dimensions with the agent, and a CAD engine builds it. The
result is measured by that engine and exported as STEP.

## What it does

- **Chat or build.** The model decides from the conversation whether you are
  asking a question or asking for a part. For a part, it works out the
  dimensions with you first and builds only from values you stated or
  accepted.
- **Construction scripts.** The model writes a `ConstructionScript`, not CAD
  code. The engines support these operations:
  - sketches: rectangle, circle, polygon (3 to 64 points);
  - extrude, pocket (through-all or to a depth);
  - revolve: on XY or YZ about the Y axis, on XZ about the Z axis;
  - cross holes: a pocket on another plane cuts straight through;
  - helix, for an external thread, and coil, for a helical spring;
  - place and fuse, for assemblies.

  There are also three templates: `l_bracket`, `stepped_shaft` and
  `housing_envelope`.
- **Assemblies, part by part.** For three or more parts, the model sends an
  assembly plan:
  1. Each part is written in its own model call and checked for the features
     the plan lists.
  2. Dawn CAD places each part from the plan's connections (on a face of an
     earlier part, or centred on a point in it).
  3. A fit check reports overlaps and fits with no clearance.
  4. After the build, a self-check compares the result with the plan and
     rebuilds the parts it names, once.

  Conversations about standard mechanisms carry a reference of their usual
  parts. These are offered to you as suggestions. The mechanisms are a screw
  jack, machine vice, flanged coupling, plummer block, knuckle joint, cotter
  joint, stuffing box and tailstock.
- **CAD engines.** You choose the engine; there is no automatic fallback.
  - `freecad`: FreeCAD 1.x in a separate process.
  - `opencascade`: the built-in OpenCascade 7.9.3 kernel, opt-in.
  - `solidedge`: through a Windows bridge. It refuses polygons, XZ revolves,
    cross holes and threads.
- **Chat models.** Models are reached over HTTP with API keys only. The
  registry has 23 providers: OpenCode Go and Zen, Anthropic, OpenAI, Google
  Gemini, Amazon Bedrock, Vercel AI Gateway, OpenRouter, DeepSeek, xAI,
  Mistral, Groq, Azure OpenAI, Together, Fireworks, Cerebras, Moonshot, Z.ai,
  Qwen and MiniMax, plus Ollama and LM Studio on this machine, and an offline
  helper. A remote call needs `allow_remote` consent. OpenAI-compatible
  providers are streamed. See
  [docs/studio-providers.md](docs/studio-providers.md).
- **Workspaces.** These hold persistent models, agent proposals you approve
  or reject, parameter-edit previews, and model undo and redo. See
  [docs/workspaces.md](docs/workspaces.md).

What "verified" means: the B-Rep is valid and the solid count is as expected.
It is not an engineering check. Dawn CAD runs no FEA or CFD and reports no
stresses or safety factors.

These are not supported: fillets, chamfers, internal threads, square thread
profiles, knurling, slots, and rotating a part when it is placed.

## Repository layout

| Path | Contents |
|---|---|
| `backend/crates/` | The Rust runtime (24 crates). The main ones are listed below. |
| `ui/` | The desktop client (React 19, TypeScript, Vite), its Electron shell in `ui/shell/`, and cross-platform packaging in `ui/packaging/` |
| `adapters/freecad/` | The FreeCAD adapter run by the `freecad` engine |
| `adapters/solidedge/`, `adapters/solidedge-bridge/` | The Solid Edge compiler and the Windows bridge |
| `src/dawn_cad_agent/` | The Python reference: the shared contracts, the FreeCAD-side script contract, and a Python Studio server that the Rust backend is tested against |
| `tests/` | Python tests |
| `docs/` | Documentation and the architecture decision records in `docs/adr/` |
| `.github/workflows/` | CI and release workflows: `studio.yml` (Rust, UI, Windows, Python and FreeCAD adapter checks), `release.yml` (Linux/Windows/macOS draft releases), and `solidedge.yml` (bridge tests) |

The main Rust crates:
- `dawn-cad-studio`: the HTTP service, settings, chat providers, design turns and assemblies;
- `dawn-cad`: the OpenCascade adapter, through `src/ffi/adapter.cpp`;
- `dawn-cad-contracts`: the construction-script contract;
- `dawn-cad-design-intent`: the design instruction and its validation;
- `dawn-cad-providers`: the FreeCAD and Solid Edge connections;
- `dawn-cad-studio-journal`: the event journal.

## Build and run

The Rust service needs OpenCascade 7.9 headers and libraries:

```bash
cd backend
cargo build --release -p dawn-cad-studio --locked
cd ..
export DAWN_CAD_STUDIO_TOKEN=devtoken-0123456789abcdef   # 16 to 128 characters
backend/target/release/dawn-cad-studio --host 127.0.0.1 --port 8765 \
  --data-dir /tmp/dawn-cad-studio-data
```

The desktop client:

```bash
cd ui
npm install
npm run build            # type-checks, then writes ui/dist
npm run dev              # dev server on :5173, proxies /api to the backend
npm run desktop          # Electron shell against a development backend
npm test                 # unit tests
```

The service can serve the built client itself with `--static-dist ui/dist`.

The AppImage:

```bash
bash ui/packaging/linux/build-appimage.sh   # stage, package, headless smoke test
```

The Python reference:

```bash
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev,serve,geometry]"
python -m pytest -q
```

## Documentation

- [docs/construction-semantics.md](docs/construction-semantics.md): planes, cuts, revolves, polygons and cross holes, exactly as the engines build them
- [docs/cad-providers.md](docs/cad-providers.md): the CAD engines
- [docs/studio-providers.md](docs/studio-providers.md): the chat providers, keys and safety limits
- [docs/studio.md](docs/studio.md) and [docs/rust-studio.md](docs/rust-studio.md): the Studio service
- [docs/workspaces.md](docs/workspaces.md): workspaces and proposals
- [docs/studio-limitations.md](docs/studio-limitations.md): limits of every reported number
- [docs/threat-model.md](docs/threat-model.md): security model
- [docs/adr/](docs/adr/): architecture decision records

## Licence, Safety & Policies

Dawn CAD Agent and Dawn CAD Studio are dual-licensed under **MIT OR Apache-2.0**
(`Copyright (c) 2026 Dawn CAD Contributors`):

- [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE)
- [NOTICE](NOTICE) — attribution, Open CASCADE notice, and trademark/no-affiliation policy
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [licenses/LGPL-2.1-OCCT.txt](licenses/LGPL-2.1-OCCT.txt) — Open CASCADE Technology (`LGPL-2.1-only WITH OCCT-exception-1.0`), FreeCAD (`LGPL-2.0-or-later`), Electron/Chromium, fonts, and dependency notices
- [DISCLAIMER.md](DISCLAIMER.md) — engineering safety & no-warranty notice
- [PRIVACY.md](PRIVACY.md) — local-first zero-telemetry policy, remote LLM egress, and confidential/ITAR CAD data guidance
- [SECURITY.md](SECURITY.md) — private vulnerability reporting via GitHub Security Advisories
- [CONTRIBUTING.md](CONTRIBUTING.md) — contribution licensing (`MIT OR Apache-2.0`) and DCO sign-off
- [CHANGELOG.md](CHANGELOG.md) — release history
