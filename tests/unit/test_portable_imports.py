"""Portable import regression tests for the Windows-only deployment.

The target runtime runs Dawn CAD and its CAD integration on one Windows desktop.
Importing the portable surfaces must therefore never require the Linux
execution layer: the strict sandbox loads ``libc`` with ``ctypes`` at import
time and refuses to load on Windows.

These tests prove the property the only way it can be proven on a Linux
development host: each import runs in a fresh interpreter whose import hook
refuses ``dawn_cad_agent.application``, ``dawn_cad_agent.tools`` and
``dawn_cad_agent.runtime``, and whose ``ctypes.CDLL`` refuses to load a C library.
A regression that reintroduces an eager Linux import fails the child process
rather than passing silently on this host.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import cast

import pytest

PROJECT_ROOT = Path(__file__).parents[2]
SOURCE_ROOT = PROJECT_ROOT / "src"
BLOCKED_PREFIXES = ("dawn_cad_agent.application", "dawn_cad_agent.tools", "dawn_cad_agent.runtime")

_PRELUDE = """
import ctypes
import json
import sys
import tempfile
from pathlib import Path

BLOCKED_PREFIXES = {blocked!r}
libc_attempts = []

_real_cdll = ctypes.CDLL


def _refusing_cdll(name, *args, **kwargs):
    text = str(name)
    if any(token in text for token in ("libc", "libSystem")):
        libc_attempts.append(text)
        raise OSError(f"the portable probe refuses to load {{text}}")
    return _real_cdll(name, *args, **kwargs)


ctypes.CDLL = _refusing_cdll


class _RefusingFinder:
    def find_spec(self, fullname, path=None, target=None):
        for prefix in BLOCKED_PREFIXES:
            if fullname == prefix or fullname.startswith(prefix + "."):
                raise ImportError(f"the portable probe refuses {{fullname}}")
        return None


sys.meta_path.insert(0, _RefusingFinder())
"""


def _run_isolated(
    script: str, *, blocked_prefixes: tuple[str, ...] = BLOCKED_PREFIXES
) -> dict[str, object]:
    """Run ``script`` in a fresh interpreter with the refusing import hook."""
    environment = dict(os.environ)
    existing = environment.get("PYTHONPATH", "")
    environment["PYTHONPATH"] = (
        f"{SOURCE_ROOT}{os.pathsep}{existing}" if existing else str(SOURCE_ROOT)
    )
    environment["PYTHONDONTWRITEBYTECODE"] = "1"
    completed = subprocess.run(
        [sys.executable, "-c", _PRELUDE.format(blocked=blocked_prefixes) + script],
        capture_output=True,
        text=True,
        env=environment,
        cwd=str(PROJECT_ROOT),
        timeout=120,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    payload = json.loads(completed.stdout.strip().splitlines()[-1])
    return cast("dict[str, object]", payload)


def test_root_import_stays_portable() -> None:
    """Importing ``dawn_cad_agent`` must not load the composition root or tool plane."""
    result = _run_isolated(
        """
import dawn_cad_agent

print(json.dumps({
    "loaded": sorted(name for name in sys.modules if name.startswith("dawn_cad_agent")),
    "settings_module": dawn_cad_agent.Settings.__module__,
    "libc_attempts": libc_attempts,
}))
"""
    )
    loaded = cast("list[str]", result["loaded"])
    assert result["settings_module"] == "dawn_cad_agent.config"
    assert result["libc_attempts"] == []
    assert "dawn_cad_agent.application" not in loaded
    assert not any(name.startswith(BLOCKED_PREFIXES) for name in loaded)


def test_contracts_and_studio_import_without_the_linux_execution_layer() -> None:
    """Contracts, the API boundary and Studio work with the core layers refused."""
    result = _run_isolated(
        """
import dawn_cad_agent.api.boundary
import dawn_cad_agent.contracts
import dawn_cad_agent.studio
from fastapi.testclient import TestClient

TOKEN = "portable-probe-token-0123456789abcdef"

with tempfile.TemporaryDirectory() as scratch:
    data_dir = Path(scratch) / "studio"
    app = dawn_cad_agent.studio.create_studio_app(data_dir=data_dir, api_token=TOKEN)
    # The context manager runs the lifespan shutdown, which closes the studio
    # journal's SQLite connection. Without it, Windows refuses to delete the
    # still-open studio-journal.sqlite3 during TemporaryDirectory cleanup
    # (PermissionError WinError 32).
    with TestClient(app, base_url="http://127.0.0.1") as client:
        health = client.get("/api/studio/health")
        refused_host = client.get("/api/studio/health", headers={"host": "attacker.example"})
        refused_token = client.post(
            "/api/studio/preview",
            json={"kind": "box", "parameters": {"length_mm": 10.0}},
        )
        data_dir_exists = data_dir.is_dir()

print(json.dumps({
    "health_status": health.status_code,
    "health_body_status": health.json().get("status"),
    "health_version": health.json().get("version"),
    "refused_host_status": refused_host.status_code,
    "refused_token_status": refused_token.status_code,
    "data_dir_exists": data_dir_exists,
    "loaded": sorted(name for name in sys.modules if name.startswith("dawn_cad_agent")),
    "libc_attempts": libc_attempts,
}))
"""
    )
    loaded = cast("list[str]", result["loaded"])
    assert result["health_status"] == 200
    assert result["health_body_status"] == "ok"
    assert result["health_version"] == "0.1.0"
    assert result["refused_host_status"] == 421
    assert result["refused_token_status"] == 401
    assert result["data_dir_exists"] is True
    assert result["libc_attempts"] == []
    assert "dawn_cad_agent.studio" in loaded
    assert "dawn_cad_agent.api.boundary" in loaded
    assert "dawn_cad_agent.contracts" in loaded
    for blocked in BLOCKED_PREFIXES:
        assert blocked not in loaded
    assert "dawn_cad_agent.tools.sandbox" not in loaded
    assert "dawn_cad_agent.tools.executor" not in loaded


def test_api_boundary_import_does_not_reach_the_application() -> None:
    """The studio's only core dependency, ``api.boundary``, stays portable."""
    result = _run_isolated(
        """
import dawn_cad_agent.api.boundary as boundary

print(json.dumps({
    "loopback": boundary.is_loopback_host("127.0.0.1"),
    "wildcard_refused": boundary.is_permitted_authority("0.0.0.0:8000"),
    "loaded": sorted(name for name in sys.modules if name.startswith("dawn_cad_agent")),
    "libc_attempts": libc_attempts,
}))
"""
    )
    loaded = cast("list[str]", result["loaded"])
    assert result["loopback"] is True
    assert result["wildcard_refused"] is False
    assert result["libc_attempts"] == []
    assert not any(name.startswith(BLOCKED_PREFIXES) for name in loaded)


def test_tools_package_imports_without_a_c_library() -> None:
    """Importing the tool plane must not load ``libc`` at import time.

    Every CLI command imports ``dawn_cad_agent.tools``. The strict sandbox used to
    load the C library while the module was imported, which raised on Windows
    (there is no ``libc.so.6``) before any command could run. The load is now
    lazy, so the import succeeds and a namespace-sandbox request reports the
    host as unsupported instead.
    """
    result = _run_isolated(
        """
import dawn_cad_agent.tools
from dawn_cad_agent.tools import sandbox

loaded_eagerly = sandbox._LIBC is not None
try:
    sandbox._libc()
except Exception as error:
    failure = type(error).__name__
else:
    failure = None
print(json.dumps({
    "imported": "dawn_cad_agent.tools" in sys.modules,
    "loaded_eagerly": loaded_eagerly,
    "failure": failure,
    "libc_attempts": libc_attempts,
}))
""",
        blocked_prefixes=("dawn_cad_agent.application", "dawn_cad_agent.runtime"),
    )
    assert result["imported"] is True
    assert result["loaded_eagerly"] is False
    assert result["failure"] == "SandboxSetupError"


def test_api_package_import_is_lazy_but_complete() -> None:
    """A bare ``import dawn_cad_agent.api`` loads no transport module eagerly."""
    result = _run_isolated(
        """
import dawn_cad_agent.api

loaded = sorted(name for name in sys.modules if name.startswith("dawn_cad_agent"))
print(json.dumps({
    "loaded": loaded,
    "public": sorted(dawn_cad_agent.api.__all__),
    "libc_attempts": libc_attempts,
}))
"""
    )
    loaded = cast("list[str]", result["loaded"])
    assert result["libc_attempts"] == []
    assert loaded == ["dawn_cad_agent", "dawn_cad_agent.api", "dawn_cad_agent.config"]
    assert "create_app" in cast("list[str]", result["public"])


@pytest.mark.skipif(
    sys.platform != "linux",
    reason=(
        "resolves dawn_cad_agent.application, the Linux core executor that is not ported to "
        "Windows; the portable import boundary is covered by the isolated tests above"
    ),
)
def test_root_lazy_exports_resolve_to_the_real_objects() -> None:
    """An explicit request for the composition root still returns the same object."""
    from importlib import import_module

    import dawn_cad_agent

    application = import_module("dawn_cad_agent.application")
    assert dawn_cad_agent.DawnCadApplication is application.DawnCadApplication
    assert dawn_cad_agent.Settings is import_module("dawn_cad_agent.config").Settings
    assert set(dawn_cad_agent.__all__) == {"DawnCadApplication", "Settings"}


def test_root_dir_and_unknown_attribute_behaviour() -> None:
    """``dir`` advertises the public surface; an unknown name is an AttributeError."""
    import dawn_cad_agent

    advertised = dir(dawn_cad_agent)
    assert "DawnCadApplication" in advertised
    assert "Settings" in advertised
    with pytest.raises(AttributeError) as error:
        _ = dawn_cad_agent.NotAnExport
    assert "NotAnExport" in str(error.value)
    assert "dawn_cad_agent" in str(error.value)


@pytest.mark.skipif(
    sys.platform != "linux",
    reason=(
        "imports the Linux core API stack whose executor dependency is not ported to "
        "Windows; the Windows-safe lazy-import check is the isolated test above"
    ),
)
def test_api_lazy_exports_match_their_defining_modules() -> None:
    """Every public API name resolves to the object its module defines."""
    from importlib import import_module

    import dawn_cad_agent.api as api

    app_module = import_module("dawn_cad_agent.api.app")
    boundary_module = import_module("dawn_cad_agent.api.boundary")
    dependencies_module = import_module("dawn_cad_agent.api.dependencies")
    envelope_module = import_module("dawn_cad_agent.api.envelope")
    middleware_module = import_module("dawn_cad_agent.api.middleware")
    schemas_module = import_module("dawn_cad_agent.api.schemas")

    assert api.create_app is app_module.create_app
    assert api.router is app_module.router
    assert api.build_middleware_stack is app_module.build_middleware_stack
    assert api.HostGuardMiddleware is boundary_module.HostGuardMiddleware
    assert api.is_permitted_authority is boundary_module.is_permitted_authority
    assert api.get_application is dependencies_module.get_application
    assert api.error_response is envelope_module.error_response
    assert api.error_response is schemas_module.error_response
    assert api.MaxBodySizeMiddleware is middleware_module.MaxBodySizeMiddleware
    assert api.HealthResponse is schemas_module.HealthResponse
    for name in api.__all__:
        assert getattr(api, name) is not None


def test_api_dir_and_unknown_attribute_behaviour() -> None:
    """The API package advertises ``__all__`` and refuses unknown names."""
    import dawn_cad_agent.api as api

    advertised = dir(api)
    for name in api.__all__:
        assert name in advertised
    with pytest.raises(AttributeError) as error:
        _ = api.NotAnExport
    assert "NotAnExport" in str(error.value)


def test_settings_public_import_compatibility() -> None:
    """``from dawn_cad_agent import Settings`` keeps working and stays validated."""
    from dawn_cad_agent import Settings
    from dawn_cad_agent.config import Settings as ConfigSettings

    assert Settings is ConfigSettings
    settings = Settings.from_env({"DAWN_CAD_AGENT_WORKER_COUNT": "2"})
    assert settings.worker_count == 2
