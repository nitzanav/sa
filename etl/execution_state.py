"""Per-ALERT_AT execution markers so alert_bot steps run once per run.

A marker is a file at data/state/execution_state/<ALERT_AT>/<step>, where
<ALERT_AT> is normalized to UTC as YYYYMMDDTHHMMSSZ. That gives the same
directory name for every offset form of the same instant (for example
2026-11-06 22:00:00+0000 and 2026-11-07 00:00:00+02).

Use from Python:

    from etl.execution_state import execution_done, is_execution_done
    if not is_execution_done(alert_at, "download_yahoo_quotes"):
        ...
        execution_done(alert_at, "download_yahoo_quotes")

Use from the Makefile via the CLI:

    ./penv python etl/execution_state.py is_done "$ALERT_AT" <step>
    ./penv python etl/execution_state.py done    "$ALERT_AT" <step>

is_done exits 0 if the marker exists, 1 if it does not. done writes the
marker file with the current UTC time as its body.
"""

from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE_DIR = ROOT / "data/state/execution_state"


def _normalize(alert_at: str) -> str:
    """Return YYYYMMDDTHHMMSSZ for alert_at. Rejects naive timestamps."""
    text = alert_at.strip()
    # Python 3.12 fromisoformat accepts "YYYY-MM-DD HH:MM:SS+0000" and
    # "+02", but to be safe convert a trailing "+0000" to "+00:00".
    if len(text) >= 5 and text[-5] in "+-" and text[-3] != ":":
        text = text[:-2] + ":" + text[-2:]
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None or parsed.tzinfo.utcoffset(parsed) is None:
        raise ValueError(f"ALERT_AT has no timezone offset: {alert_at!r}")
    return parsed.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def _marker(alert_at: str, step: str) -> Path:
    if "/" in step or not step:
        raise ValueError(f"invalid step name: {step!r}")
    return STATE_DIR / _normalize(alert_at) / step


def is_execution_done(alert_at: str, step: str) -> bool:
    return _marker(alert_at, step).exists()


def execution_done(alert_at: str, step: str) -> None:
    path = _marker(alert_at, step)
    path.parent.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    path.write_text(now + "\n")


def _main(argv: list[str]) -> int:
    if len(argv) != 4 or argv[1] not in {"is_done", "done"}:
        print(
            "usage: execution_state.py (is_done|done) <ALERT_AT> <step>",
            file=sys.stderr,
        )
        return 2
    _, action, alert_at, step = argv
    if action == "is_done":
        return 0 if is_execution_done(alert_at, step) else 1
    execution_done(alert_at, step)
    return 0


if __name__ == "__main__":
    sys.exit(_main(sys.argv))
