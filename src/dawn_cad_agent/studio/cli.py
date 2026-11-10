"""The studio command line adapter.

The CLI resolves a loopback bind, mints the per-launch studio token, and
starts the ASGI server through ``uvicorn``. The server is bound only to
the loopback interface; a wildcard or routable address is refused before
a socket exists. ``uvicorn`` is started without proxy headers because
trusting ``X-Forwarded-Host`` would defeat the Host guard.

In ``--worker`` mode the data directory is mandatory: it must be named by
``--data-dir`` or ``DAWN_CAD_STUDIO_DATA_DIR``. The geometry worker refuses to
start without one instead of falling back to the home directory or a shared
temporary directory, so every worker owns one isolated Studio data directory
and journal. The normal (non-worker) Studio keeps its documented defaults.
"""

from __future__ import annotations

import argparse
import os
import socket
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import Final, TextIO

from fastapi import FastAPI

from dawn_cad_agent.studio.boundary import (
    NOT_LOOPBACK_MESSAGE,
    STUDIO_TOKEN_ENV_VAR,
    is_loopback_host,
)
from dawn_cad_agent.studio.server import create_studio_app

PROGRAM_NAME: Final[str] = "python -m dawn_cad_agent.studio"
STUDIO_DATA_DIR_ENV_VAR: Final[str] = "DAWN_CAD_STUDIO_DATA_DIR"
DEFAULT_HOST: Final[str] = "127.0.0.1"
DEFAULT_PORT: Final[int] = 8765
MIN_PORT: Final[int] = 1
MAX_PORT: Final[int] = 65_535
LOG_LEVEL: Final[str] = "warning"
LISTEN_BACKLOG: Final[int] = 2048
UVICORN_MODULE_NAME: Final[str] = "uvicorn"
WORKER_DATA_DIR_REQUIRED_MESSAGE: Final[str] = (
    "--worker requires an explicit --data-dir or DAWN_CAD_STUDIO_DATA_DIR; the "
    "geometry worker never falls back to the home directory or a shared "
    "temporary directory"
)
EPILOG: Final[str] = (
    "Exit codes: 0 served; 1 the uvicorn module is not installed; 2 a usage error occurred."
)

EXIT_OK: Final[int] = 0
EXIT_ERROR: Final[int] = 1
EXIT_USAGE: Final[int] = 2


@dataclass(frozen=True, slots=True)
class ServeTarget:
    host: str
    port: int

    @property
    def url(self) -> str:
        authority = f"[{self.host}]" if ":" in self.host else self.host
        return f"http://{authority}:{self.port}"


def build_target(host: str | None = None, port: int | None = None) -> ServeTarget:
    """Resolve a loopback host/port pair, refusing anything else."""
    resolved_host = DEFAULT_HOST if host is None else host.strip()
    if not is_loopback_host(resolved_host):
        raise ValueError(NOT_LOOPBACK_MESSAGE)
    resolved_port = DEFAULT_PORT if port is None else port
    if isinstance(resolved_port, bool) or not isinstance(resolved_port, int):
        raise ValueError(f"port must be an integer between {MIN_PORT} and {MAX_PORT}")
    if not MIN_PORT <= resolved_port <= MAX_PORT:
        raise ValueError(f"port must be between {MIN_PORT} and {MAX_PORT}")
    return ServeTarget(host=resolved_host, port=resolved_port)


def load_uvicorn() -> ModuleType:
    try:
        from importlib import import_module

        return import_module(UVICORN_MODULE_NAME)
    except ImportError as error:
        raise RuntimeError(
            "the studio CLI needs uvicorn; install it with 'pip install dawn-cad-agent[serve]'"
        ) from error


def _bind_listener(target: ServeTarget) -> socket.socket:
    """Bind the loopback listener before the launch token is minted.

    A second launch on the same data directory and port must fail at the
    socket, not by replacing the running server's ``studio-token`` file with
    a token no process accepts. The listener is handed to ``uvicorn`` as a
    pre-bound socket, so the bind happens exactly once.
    """
    family = socket.AF_INET6 if ":" in target.host else socket.AF_INET
    listener = socket.socket(family, socket.SOCK_STREAM)
    try:
        if sys.platform == "win32":
            # Windows `SO_REUSEADDR` would let a second process bind the same
            # port; exclusive use is what makes the failed-launch contract
            # hold there. POSIX reuses the address after a clean restart.
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((target.host, target.port))
        listener.listen(LISTEN_BACKLOG)
    except OSError:
        listener.close()
        raise
    return listener


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog=PROGRAM_NAME,
        description=(
            "Run the Dawn CAD standalone HTTP service on a loopback "
            "interface. The host defaults to 127.0.0.1 and is refused for "
            "anything else; the token is taken from DAWN_CAD_STUDIO_TOKEN or "
            "minted into the studio data directory. With --worker the same "
            "command runs the internal geometry worker instead (ADR-0010)."
        ),
        epilog=EPILOG,
    )
    parser.add_argument(
        "--host",
        default=DEFAULT_HOST,
        help="loopback address; refused if not 127.0.0.1, ::1, or localhost",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_PORT,
        help=f"TCP port to bind, {MIN_PORT} to {MAX_PORT}",
    )
    parser.add_argument(
        "--data-dir",
        default=None,
        help=(
            "absolute path to the studio data directory; with --worker it is "
            "required (DAWN_CAD_STUDIO_DATA_DIR is accepted instead); otherwise it "
            "defaults to the standard Dawn CAD data directory or the system "
            "temporary folder"
        ),
    )
    parser.add_argument(
        "--worker",
        action="store_true",
        help=(
            "run the internal geometry worker (ADR-0010): bind 127.0.0.1:0, "
            "require DAWN_CAD_WORKER_TOKEN (at least 32 characters), and print one "
            "DAWN_CAD_WORKER_READY line; --host and --port are ignored"
        ),
    )
    return parser


def _resolve_data_dir(arguments: argparse.Namespace) -> Path:
    raw = arguments.data_dir
    if raw:
        return Path(raw).expanduser().resolve(strict=False)
    from dawn_cad_agent.studio.settings import resolve_studio_data_dir_from_env

    return resolve_studio_data_dir_from_env(os.environ)


def _resolve_worker_data_dir(arguments: argparse.Namespace) -> Path:
    """Resolve the worker data directory, refusing every implicit fallback.

    The geometry worker is only started with a directory the caller named
    explicitly: ``--data-dir`` wins, then ``DAWN_CAD_STUDIO_DATA_DIR``. A missing,
    blank, or non-string value fails closed with
    :data:`WORKER_DATA_DIR_REQUIRED_MESSAGE` instead of reaching the home
    directory or the shared temporary folder. That keeps each worker's
    ``studio-journal.sqlite3`` inside its own front door's data directory.
    """
    raw = arguments.data_dir
    if raw is None:
        raw = os.environ.get(STUDIO_DATA_DIR_ENV_VAR)
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError(WORKER_DATA_DIR_REQUIRED_MESSAGE)
    return Path(raw.strip()).expanduser().resolve(strict=False)


def main(
    argv: Sequence[str] | None = None,
    *,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
) -> int:
    """Run ``python -m dawn_cad_agent.studio`` and return the process exit code."""
    out = sys.stdout if stdout is None else stdout
    err = sys.stderr if stderr is None else stderr
    parser = build_parser()
    arguments = parser.parse_args(list(argv) if argv is not None else None)
    if arguments.worker:
        from dawn_cad_agent.studio.worker import run_worker

        try:
            worker_data_dir = _resolve_worker_data_dir(arguments)
        except ValueError as error:
            err.write(f"{error}\n")
            return EXIT_USAGE
        try:
            uvicorn = load_uvicorn()
        except RuntimeError as error:
            err.write(f"{error}\n")
            return EXIT_ERROR
        return run_worker(
            data_dir=worker_data_dir,
            uvicorn_module=uvicorn,
            stdout=out,
            stderr=err,
        )
    try:
        target = build_target(arguments.host, arguments.port)
    except ValueError as error:
        err.write(f"{NOT_LOOPBACK_MESSAGE}: {error}\n")
        return EXIT_USAGE
    try:
        uvicorn = load_uvicorn()
    except RuntimeError as error:
        err.write(f"{error}\n")
        return EXIT_ERROR
    data_dir = _resolve_data_dir(arguments)
    try:
        listener = _bind_listener(target)
    except OSError as error:
        err.write(f"the studio could not bind {target.url}: {error}\n")
        return EXIT_ERROR
    try:
        # The token is minted (and stored) by ``create_studio_app`` only now
        # that the socket is ours: a failed bind never touches the token file
        # of a server that is already running on this data directory.
        app: FastAPI = create_studio_app(data_dir=data_dir)
        _emit(
            out,
            {
                "host": target.host,
                "loopback": True,
                "port": target.port,
                "url": target.url,
                "token_environment_variable": STUDIO_TOKEN_ENV_VAR,
                "data_dir": str(data_dir),
            },
        )
        try:
            config = uvicorn.Config(
                app,
                log_level=LOG_LEVEL,
                access_log=False,
                proxy_headers=False,
                forwarded_allow_ips="",  # explicit: refuse forwarded headers
            )
            uvicorn.Server(config).run(sockets=[listener])
        except KeyboardInterrupt:
            # Same contract as `uvicorn.run`: Ctrl-C is a clean stop.
            pass
        except OSError as error:
            err.write(f"the studio could not bind {target.url}: {error}\n")
            return EXIT_ERROR
    finally:
        listener.close()
    return EXIT_OK


def _emit(stream: TextIO, payload: dict[str, object]) -> None:
    import json

    stream.write(json.dumps(payload, indent=2, sort_keys=True) + "\n")
    stream.flush()


__all__ = (
    "DEFAULT_HOST",
    "DEFAULT_PORT",
    "PROGRAM_NAME",
    "build_parser",
    "build_target",
    "load_uvicorn",
    "main",
)


if __name__ == "__main__":  # pragma: no cover - module entry point
    raise SystemExit(main())
