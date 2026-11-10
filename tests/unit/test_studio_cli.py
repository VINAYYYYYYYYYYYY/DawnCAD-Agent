"""The studio CLI binds before it mints the launch token.

A second ``python -m dawn_cad_agent.studio`` on the same data directory and port
must fail at the socket, never by replacing the running server's
``studio-token`` file with a token no process accepts. These tests drive the
real ``main`` with a fake ``uvicorn`` module so no socket is served.
"""

from __future__ import annotations

import io
import json
import socket
from pathlib import Path

import pytest

from dawn_cad_agent.studio import cli as studio_cli


class _FakeServer:
    def __init__(self, config: object) -> None:
        self.config = config
        self.sockets: list[socket.socket] = []

    def run(self, sockets: list[socket.socket] | None = None) -> None:
        self.sockets = list(sockets or [])


class _FakeUvicorn:
    """The small part of uvicorn's surface the CLI uses today.

    ``run`` performs the bind the old code depended on, so the busy-port case
    proves the ordering: before the fix the CLI reached ``run`` (and minted
    the token first); after it the CLI never reaches ``run`` at all.
    """

    def __init__(self) -> None:
        self.servers: list[_FakeServer] = []

    def Config(self, app: object, **kwargs: object) -> dict[str, object]:
        return {"app": app, **kwargs}

    def Server(self, config: object) -> _FakeServer:
        server = _FakeServer(config)
        self.servers.append(server)
        return server

    def run(self, app: object, **kwargs: object) -> None:
        probe = socket.socket()
        try:
            probe.bind((str(kwargs["host"]), int(kwargs["port"])))  # type: ignore[arg-type]
            probe.listen(1)
        finally:
            probe.close()


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def test_a_failed_bind_never_mints_or_replaces_the_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("DAWN_CAD_STUDIO_TOKEN", raising=False)
    monkeypatch.setattr(studio_cli, "load_uvicorn", _FakeUvicorn)
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True)
    existing = "existing-launch-token-0123456789abcdef01234\n"
    (data_dir / "studio-token").write_text(existing, encoding="utf-8")
    occupied = socket.socket()
    occupied.bind(("127.0.0.1", 0))
    occupied.listen(1)
    try:
        port = int(occupied.getsockname()[1])
        stdout = io.StringIO()
        stderr = io.StringIO()
        code = studio_cli.main(
            ["--port", str(port), "--data-dir", str(data_dir)],
            stdout=stdout,
            stderr=stderr,
        )
    finally:
        occupied.close()
    assert code == studio_cli.EXIT_ERROR
    assert "could not bind" in stderr.getvalue()
    # The token file of the server that holds the port is untouched: the
    # failed launch never reached the code that mints one.
    assert (data_dir / "studio-token").read_text(encoding="utf-8") == existing


def test_a_successful_launch_mints_after_binding_and_serves_the_socket(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("DAWN_CAD_STUDIO_TOKEN", raising=False)
    fake = _FakeUvicorn()
    monkeypatch.setattr(studio_cli, "load_uvicorn", lambda: fake)
    data_dir = tmp_path / "data"
    port = _free_port()
    stdout = io.StringIO()
    stderr = io.StringIO()
    code = studio_cli.main(
        ["--port", str(port), "--data-dir", str(data_dir)],
        stdout=stdout,
        stderr=stderr,
    )
    assert code == studio_cli.EXIT_OK
    assert stderr.getvalue() == ""
    token = (data_dir / "studio-token").read_text(encoding="utf-8").strip()
    assert len(token) == 43
    banner = json.loads(stdout.getvalue())
    assert banner["port"] == port
    assert banner["data_dir"] == str(data_dir)
    assert len(fake.servers) == 1
    served = fake.servers[0].sockets
    assert len(served) == 1
    # uvicorn received the already-bound, already-listening socket; the CLI
    # closed its own handle when the server returned.
    assert served[0].fileno() == -1
