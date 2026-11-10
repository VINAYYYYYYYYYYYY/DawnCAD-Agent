"""Credential-shaped text redaction, shared by every egress path.

The core model gateway (:mod:`dawn_cad_agent.runtime.model_gateway`) and the
Studio chat/design routes both send operator-supplied text off the machine.
This module is the one pattern set they share: a key, a PEM private-key
block, an ``Authorization`` header, a GitHub token, an AWS access key id or a
``secret = value`` assignment is replaced with :data:`REDACTED` before it can
leave.

The module deliberately imports nothing from :mod:`dawn_cad_agent`: the portable
Studio surface must be importable on Windows without the Linux execution
layer (``tests/unit/test_portable_imports.py``). The pattern set and the
replacement marker are the review1 H10 control; the Rust port lives in
``backend/crates/dawn-cad-runtime/src/gateway/redact.rs``.
"""

from __future__ import annotations

import re
from typing import Final

#: The marker that replaces every redacted value.
REDACTED: Final[str] = "<redacted>"

_SECRET_VALUE: Final[str] = r"[\"']?(?!<redacted>)[^\s\"',;]+[\"']?"
_SECRET_ASSIGNMENT: Final[str] = rf"[\"']?\s*[:=]\s*{_SECRET_VALUE}"
_SECRET_KEYS: Final[str] = (
    r"aws[_-]?(?:secret[_-]?access[_-]?key|access[_-]?key[_-]?id|session[_-]?token)"
    r"|api[_-]?key|api[_-]?secret|client[_-]?secret|secret[_-]?key|private[_-]?key"
    r"|access[_-]?key|passphrase|password|passwd|secret|token|credentials?|authorization"
)
# Underscores and hyphens separate name segments, so OPENAI_API_KEY and
# db-password name secrets; a regex \b would treat them as word characters.
_SECRET_NAME: Final[str] = (
    rf"(?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_-])*(?:{_SECRET_KEYS})(?![A-Za-z0-9])"
)
_SECRET_PATTERNS: Final[tuple[tuple[re.Pattern[str], str], ...]] = (
    (
        re.compile(
            r"-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----[\s\S]*?"
            r"(?:-----END(?: [A-Z0-9]+)* PRIVATE KEY-----|\Z)"
        ),
        REDACTED,
    ),
    (
        re.compile(
            rf"(?im)(?P<header>\b(?:proxy-)?authorization[ \t]*+:[ \t]*+)(?!{REDACTED})[^\r\n]+"
        ),
        rf"\g<header>{REDACTED}",
    ),
    (re.compile(r"\bsk-[A-Za-z0-9_\-]{12,}"), REDACTED),
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._\-]{12,}"), REDACTED),
    (re.compile(r"(?i)\bgh[pousr]_[A-Za-z0-9]{16,}"), REDACTED),
    (re.compile(r"(?i)\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b"), REDACTED),
    (
        re.compile(
            rf"(?i)\"(?P<key>{_SECRET_NAME})\"(?P<sep>\s*:\s*)\"(?!{REDACTED}\")(?:[^\"\\]|\\.)+\""
        ),
        rf'"\g<key>"\g<sep>"{REDACTED}"',
    ),
    (re.compile(rf"(?i){_SECRET_NAME}{_SECRET_ASSIGNMENT}"), REDACTED),
)
_SECRET_NAME_PATTERN: Final[re.Pattern[str]] = re.compile(rf"(?i){_SECRET_NAME}")


def redact_secrets(text: str) -> tuple[str, int]:
    """Return ``text`` with credential-shaped values replaced, and a count.

    Every pattern is applied in order to the result of the previous one, so
    the output is stable and the count is the number of replacements.
    """
    findings = 0
    result = text
    for pattern, replacement in _SECRET_PATTERNS:
        result, count = pattern.subn(replacement, result)
        findings += count
    return result, findings


def is_secret_name(value: str) -> bool:
    """Whether ``value`` names a secret (for metadata keys)."""
    return _SECRET_NAME_PATTERN.search(value) is not None


__all__ = ("REDACTED", "is_secret_name", "redact_secrets")
