"""Dawn CAD standalone surface.

The studio is a loopback-only FastAPI reference service for parametric CAD
and analysis interoperability. The desktop UI was removed on 2026-11-03;
its design is recorded in ``docs/ui-design-dna.md``. The Python surface is
intentionally separate from the core ``dawn_cad_agent.application`` composition
root: the two surfaces share only the contract helpers (loopback authority
predicate, error envelope shape) and nothing else.

Public entry points:

- :func:`dawn_cad_agent.studio.server.create_studio_app` builds a FastAPI
  instance for tests and in-process embedding.
- :func:`dawn_cad_agent.studio.cli.main` runs the studio HTTP server through
  ``python -m dawn_cad_agent.studio``.
"""

from __future__ import annotations

from dawn_cad_agent.studio.server import (
    STUDIO_PREFIX,
    STUDIO_VERSION,
    build_lifespan,
    build_middleware_stack,
    create_studio_app,
)

__all__ = (
    "STUDIO_PREFIX",
    "STUDIO_VERSION",
    "build_lifespan",
    "build_middleware_stack",
    "create_studio_app",
)
