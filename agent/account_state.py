from __future__ import annotations

from pathlib import Path
from file_io import read_json_strict, write_json

ROOT = Path(__file__).resolve().parents[1]
STATE_PATH = ROOT / "config" / "account_state.json"
_DEFAULT_STATE = {"current_uid": None, "accounts": {}}


def load_account_state() -> dict:
    """Load persisted account state, retrying transient Windows sharing locks.

    Returns a blank state only when the file does not exist or contains invalid
    JSON; persistent OS/permission failures propagate so read-modify-write
    callers never overwrite existing state with a blank snapshot.
    """
    try:
        data = read_json_strict(STATE_PATH, default=_DEFAULT_STATE)
    except ValueError:
        return {"current_uid": None, "accounts": {}}
    return data if isinstance(data, dict) else {"current_uid": None, "accounts": {}}


def save_account_state(state: dict) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    write_json(STATE_PATH, state)
