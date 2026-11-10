"""The DeepSeek Harness (``dsh``) headless chat provider.

``dsh`` is the operator's own command-line harness. Dawn CAD never holds a
credential: the headless profile reads its own provider configuration, and
Dawn CAD only runs the CLI.

The exact argv
--------------

.. code-block:: text

    dsh --profile headless --json --model <model> -

* ``--profile headless`` selects the one-shot surface: it answers a single
  task and exits, with no Host, HTTP or browser layer.
* ``--json`` prints the run as newline-delimited events instead of the
  final message. The terminal ``final`` event carries the answer; ``text``
  and ``thinking`` events carry the assistant's committed content.
* ``--model`` names the model the turn uses. Dawn CAD's default is
  :data:`DEFAULT_MODEL`; a request may override it.
* ``-`` tells the headless profile to read the task from standard input.
  The prompt is therefore never placed on the argv.

The child runs in a private temporary directory with a sanitized
environment; see :mod:`dawn_cad_agent.studio.providers.cli_runtime` for the
shared contract.
"""

from __future__ import annotations

import json
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Final

from dawn_cad_agent.studio.providers.base import (
    ChatOutcome,
    ProviderProtocolError,
    ProviderSubprocessError,
)
from dawn_cad_agent.studio.providers.cli_runtime import (
    CliInvocation,
    CliRun,
    CliSpec,
    consent_message,
    failure_excerpt,
    failure_text,
    program_or_reason,
    run,
    timeout_seconds,
)

#: The provider id of the DSH CLI route.
PROVIDER_ID: Final[str] = "dsh_cli"

#: The model the headless profile uses when the request names none.
DEFAULT_MODEL: Final[str] = "opencode-go/deepseek-v4.1-flash"

#: The identity and the fixed probe commands of the DSH CLI.
SPEC: Final[CliSpec] = CliSpec(
    id=PROVIDER_ID,
    name="DSH CLI",
    binary="dsh",
    path_override_env="DAWN_CAD_STUDIO_DSH_CLI_PATH",
    version_args=("--version",),
    # ``dsh`` has no separate sign-in status command: a successful version
    # probe is the only cheap, non-interactive proof that the CLI runs.
    auth_args=("--version",),
    env_passthrough=("DSH_HOME",),
)


def build_argv(model: str | None = None) -> tuple[str, ...]:
    """Return the exact argv of one DSH headless turn.

    The model falls back to :data:`DEFAULT_MODEL` when the request names
    none, so the turn is always explicit about the model it uses. The
    trailing ``-`` makes the CLI read the prompt from standard input.
    """
    return (
        "--profile",
        "headless",
        "--json",
        "--model",
        model or DEFAULT_MODEL,
        "-",
    )


def chat(
    model: str | None,
    prompt: str,
    environ: Mapping[str, str],
) -> ChatOutcome:
    """Run one DSH headless turn.

    Raises the typed provider failure the Studio route maps onto a
    sanitized status. The CLI's own text is bounded and never carries a
    credential.
    """
    program = program_or_reason(SPEC, environ)
    with tempfile.TemporaryDirectory(prefix="dawn-cad-dsh-") as workdir:
        argv = build_argv(model)
        outcome = run(
            CliInvocation(
                spec=SPEC,
                program=program,
                argv=argv,
                stdin=prompt.encode("utf-8"),
                timeout=float(timeout_seconds(environ)),
                environ=environ,
                workdir=Path(workdir),
            )
        )
    if not outcome.succeeded():
        raise ProviderSubprocessError(failure_message(outcome))
    text, failure, reasoning, thinking_signature = parse_events(outcome.stdout)
    if failure is not None:
        raise ProviderSubprocessError(failure)
    if text is None or not text.strip():
        raise ProviderProtocolError("the DSH CLI produced no assistant message")
    return ChatOutcome(
        text=text,
        provider=PROVIDER_ID,
        model=model or DEFAULT_MODEL,
        offline=False,
        reasoning=reasoning,
        thinking_signature=thinking_signature,
    )


def failure_message(outcome: CliRun) -> str:
    """Return the bounded failure text of a CLI run that did not exit zero."""
    detail = failure_excerpt(outcome.stderr)
    if detail:
        return detail
    detail = failure_excerpt(outcome.stdout)
    if detail:
        return detail
    status = outcome.status
    return f"the DSH CLI exited with status {status if status is not None else -1}"


def parse_events(stdout: bytes) -> tuple[str | None, str | None, str | None, str | None]:
    """Read the newline-delimited JSON events the headless profile prints.

    The return value is ``(text, failure, reasoning, thinking_signature)``.
    The terminal ``final`` event is the authoritative answer; streamed
    ``text`` events are the fallback when a run did not send one. All
    ``thinking`` events are concatenated in order, and the last signature
    a reasoning event carries is kept.

    A reasoning block's signature is emitted under ``signature``,
    ``thinking_signature`` or ``thinkingSignature``; all three spellings
    are read because the CLI's durable log and its projection use
    different names.
    """
    text = stdout.decode("utf-8", errors="replace")
    streamed: list[str] = []
    final_text: str | None = None
    failure: str | None = None
    reasoning: list[str] = []
    thinking_signature: str | None = None
    parsed_any = False
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        parsed_any = True
        kind = event.get("type")
        kind = kind if isinstance(kind, str) else ""
        candidate: str | None = None
        if kind == "text":
            chunk = _event_text(event)
            if chunk is not None:
                streamed.append(chunk)
        elif kind == "thinking":
            chunk = _event_text(event)
            if chunk is not None:
                reasoning.append(chunk)
            signature = _event_signature(event)
            if signature is not None:
                thinking_signature = signature
        elif kind == "final":
            answer = event.get("text")
            if not isinstance(answer, str):
                answer = event.get("message")
            if isinstance(answer, str):
                final_text = answer
        elif kind == "error":
            candidate = _event_message(event.get("error"))
            if candidate is None:
                message = event.get("message")
                if isinstance(message, str):
                    bounded = failure_text(message)
                    candidate = bounded or None
        elif kind == "status":
            candidate = _turn_end_failure(event)
        if candidate is not None and failure is None:
            failure = candidate
    if not parsed_any:
        raise ProviderProtocolError("the DSH CLI output carried no JSON event")
    joined_reasoning = "".join(reasoning)
    answer = final_text if final_text else ("".join(streamed) or None)
    return (
        answer,
        failure,
        joined_reasoning or None,
        thinking_signature,
    )


def _event_text(event: dict[str, object]) -> str | None:
    """Return the assistant or reasoning text of one event."""
    for key in ("text", "thinking", "reasoning"):
        value = event.get(key)
        if isinstance(value, str):
            return value
    for container in ("block", "part", "thinking"):
        nested = event.get(container)
        if isinstance(nested, dict):
            value = nested.get("text")
            if isinstance(value, str):
                return value
    return None


def _event_signature(event: dict[str, object]) -> str | None:
    """Return the opaque signature of one reasoning event, if it has one."""
    for key in ("signature", "thinking_signature", "thinkingSignature"):
        value = event.get(key)
        if isinstance(value, str) and value:
            return value
    for container in ("block", "part", "thinking"):
        nested = event.get(container)
        if not isinstance(nested, dict):
            continue
        for key in ("signature", "thinking_signature", "thinkingSignature"):
            value = nested.get(key)
            if isinstance(value, str) and value:
                return value
    return None


def _event_message(value: object) -> str | None:
    """Return the bounded text of a failure event."""
    message = ""
    if isinstance(value, str):
        message = failure_text(value)
    elif isinstance(value, dict):
        text = value.get("message")
        if isinstance(text, str):
            message = failure_text(text)
    return message or None


def _turn_end_failure(event: dict[str, object]) -> str | None:
    """Return the failure of a ``turn_end`` status whose reason is an error."""
    if event.get("phase") != "turn_end":
        return None
    reason = event.get("reason")
    if not isinstance(reason, dict):
        if reason == "error":
            return "the DSH CLI reported an error"
        return None
    if reason.get("kind") != "error":
        return None
    message = _event_message(reason.get("error"))
    if message is None:
        message = _event_message(reason)
    return message or "the DSH CLI reported an error"


def consent_refusal() -> str:
    """Return the refusal the route shows when the operator did not consent."""
    return consent_message(PROVIDER_ID)


__all__ = (
    "DEFAULT_MODEL",
    "PROVIDER_ID",
    "SPEC",
    "build_argv",
    "chat",
    "consent_refusal",
    "failure_message",
    "parse_events",
)
