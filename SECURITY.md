# Security Policy

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Please report security issues privately using **GitHub Private Vulnerability Reporting (Security Advisories)** on this repository:

- <https://github.com/VINAYYYYYYYYYYYY/DawnCAD-Agent/security/advisories/new>

If private reporting is temporarily unavailable, open a brief public issue asking a maintainer to enable private advisories without including exploit details.

## What to Include

To help reproduce and resolve the report quickly, please share:

- Affected component (`dawn-cad-studio`, `dawn-cad` C++/OCCT FFI, Electron shell/preload, UI, FreeCAD/Solid Edge adapter, or packaging/CI)
- Affected version or commit SHA and operating system
- Reproduction steps or a minimal proof of concept
- Impact assessment (e.g., cross-origin access, credential leak, command injection, path traversal, arbitrary file write, sandbox escape, or OCCT parser crash)

## Security Architecture & Scope

Dawn CAD enforces defense-in-depth boundaries (see [`docs/threat-model.md`](docs/threat-model.md)):

- **Loopback-only HTTP boundary** (`127.0.0.1` / `::1`) with Host validation, Origin/CORS denial, Content-Security-Policy, and per-launch bearer authentication.
- **Credential protection:** API keys are stored in the OS Keychain when available (with `0600` file fallback), never passed via `argv`, and scrubbed from logs and diagnostics.
- **Hardened Electron shell:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict IPC sender and origin checks, and popup/navigation denial.
- **Fail-closed subprocess execution:** External CAD processes run with scrubbed environments, explicit timeouts, and process-tree / Job Object termination.
- **Tamper-evident journal:** `studio-journal.sqlite3` maintains a SHA-256 hash chain verifiable via `/api/studio/journal/verify`.

## Supported Versions

During pre-1.0 development, security fixes apply to the `main` branch and the latest tagged release (`v0.x`).

## Disclosure Process

- Maintainers aim to acknowledge private reports within **7 days**.
- Once validated, we coordinate a fix and release, then publish a GitHub Security Advisory crediting the reporter unless anonymity is requested.
