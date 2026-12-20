"""MaaPetit MCP server: lets a user's own AI tool help with first-time setup.

Speaks MCP over stdio with the standard library only, so the bundled Python runs it.
Reading is always available. Writing needs --allow-write and the app to be closed,
because the app keeps its config in memory and would overwrite the change on save.
Nothing here starts tasks, controls the game or contacts the network.
"""
from datetime import datetime
import argparse
import errno
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from uuid import uuid4

from maapetit.agent.runtime_paths import data_directory
from maapetit.paths import app_root

ROOT = app_root()
DATA_DIR = data_directory(ROOT)
CONFIG = DATA_DIR / "config" / "mxu-MaaPetit.json"
BACKUPS = DATA_DIR / "config" / "ai-backups"
MANUAL = ROOT / "docs" / "manual.md"
_DEFAULT_MANUAL = MANUAL
PROTOCOL_VERSION = "2025-06-18"
MAX_BACKUPS = 20
ALLOW_WRITE = False


class ToolError(Exception):
    """A problem the AI can explain to the user or correct."""


class InvalidParamsError(Exception):
    """The request parameters cannot be passed to an MCP method."""


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))

# Keep paths, write permission and overridable operations shared by all tools.
# Import the tool registry last, after all handlers are available.
from .task_schema import (
    HIDDEN_GROUPS,
    ROUTE_TEST_ENTRY,
    load_interface,
    visible,
    LEGACY_START_GAME_NAMES,
    canonical_task_name,
    task_definitions,
    option_keys,
    _password_field_names,
    _YES_CASE_NAMES,
    _NO_CASE_NAMES,
    _is_visible_entry,
    _visible_task_entries,
    _summarize_page_tasks,
    _find_duplicates,
    _new_task_id,
    _resolve_preset_task_def,
    _find_switch_case,
    _default_option_value,
    _initialize_option_values,
    _convert_preset_option_value,
    _preserve_task_secrets,
    _redact_preset_option_value,
    _visible_presets,
    _redact_option_value,
    describe_option,
    page_of,
    task_of,
    checked_value,
)
from .config_store import (
    LINUX_APP_NAMES,
    _linux_running,
    _macos_running,
    running,
    load_config,
    _BACKUP_SECRETS,
    _BACKUP_METADATA,
    _remove_legacy_webhooks,
    _prepare_backup,
    _display_backup_path,
    save_config,
    writable_config,
)
from .manual import (
    _FENCE_RE,
    _parse_markdown_headings,
    _iter_nav_items,
    _slug_from_manual_path,
    _load_structured_manual_pages,
    _match_text,
    _read_legacy_manual,
    read_manual,
)
from .queries import get_setup_status, list_tasks, list_presets, get_task_options
from .mutations import (
    set_task_enabled,
    add_task,
    remove_task,
    reorder_tasks,
    apply_preset,
    set_task_option,
    set_game_keys,
)
from .server import PAGE, TASK, READ_TOOLS, WRITE_TOOLS, tools, schema, handle, text_result, main
