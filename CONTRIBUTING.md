# Contributing to Dawn CAD

Thank you for your interest in contributing to Dawn CAD Agent and Dawn CAD Studio!

## Licensing of Contributions (Inbound = Outbound)

This project is dual-licensed under **MIT OR Apache-2.0** ([`LICENSE-MIT`](LICENSE-MIT) and [`LICENSE-APACHE`](LICENSE-APACHE)).

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this repository by you, as defined in Section 5 of the Apache-2.0 license, is dual-licensed under `MIT OR Apache-2.0` without any additional terms or conditions.

## Developer Certificate of Origin (DCO)

Every commit submitted in a pull request must include a `Signed-off-by` trailer certifying the **Developer Certificate of Origin (DCO) v1.1** (<https://developercertificate.org/>).

By adding a `Signed-off-by` line to your commit, you certify that you created the contribution or have the right to submit it under the project's open-source licenses (`MIT OR Apache-2.0`) and understand that your contribution and sign-off are publicly recorded.

Sign off commits automatically with Git:

```bash
git commit -s -m "your concise commit message"
```

This appends:

```text
Signed-off-by: Your Name <your.email@example.com>
```

Use your real name (or consistent developer identity) and an email address reachable for attribution.

## Development Hygiene & Testing

- **Never touch user data directories** (`~/.local/share/dawn-cad-agent`). Always run tests and local launches against isolated temporary directories (`--data-dir $(mktemp -d)`).
- **Preserve honesty guarantees:** Never fabricate geometry measurements, FEA/CFD values, solver verdicts, or silent CAD provider fallbacks (see [`docs/studio-limitations.md`](docs/studio-limitations.md) and [`DISCLAIMER.md`](DISCLAIMER.md)).
- **Run relevant checks before opening a PR:**
  - Rust workspace: `cd backend && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace --release`
  - Native OCCT crate: `cd backend/crates/dawn-cad && cargo test --release`
  - UI & Electron shell: `cd ui && npm run typecheck && npm test && npm run test:shell && npm run build`
  - Python reference: `.venv/bin/python -m pytest -q && .venv/bin/python -m ruff check src/dawn_cad_agent/studio && .venv/bin/python -m mypy --strict src/dawn_cad_agent/studio`

## Security Issues

Do not submit security bugs as public issues or pull requests. Follow [`SECURITY.md`](SECURITY.md) to report privately via GitHub Security Advisories.
