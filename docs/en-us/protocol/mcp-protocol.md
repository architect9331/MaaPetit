# MCP Tool Protocol

`python -m maapetit.mcp` ([mcp.py](../../../src/maapetit/mcp.py)) is a stdlib-only local stdio MCP server for external AI clients to inspect and edit initial configuration (`ai/mcp_server.py` is a deprecated shim slated for removal in `v0.4.0`). It makes no network calls and cannot start tasks, control the game, or read credentials.

## JSON-RPC 2.0 Transport

- `stdin` / `stdout` force `UTF-8` and `\n` line endings (one JSON-RPC message per line); `PROTOCOL_VERSION = "2025-06-18"`.
- Supported methods: `initialize`, `ping`, `tools/list`, `tools/call` (unknown methods return `-32601`).
- Validation and runtime refusals return readable messages in tool results with `"isError": true`.

## Modes & Write Guards

| Mode | Command | Capabilities |
| --- | --- | --- |
| Read-only (default) | `python -m maapetit.mcp` | Exposes 4 read-only tools |
| Write | `python -m maapetit.mcp --allow-write` | Adds 4 write tools |

Before writing, the server enforces:

1. `--allow-write` is set.
2. Desktop app is not running (Windows checks `tasklist` for `MaaPetit.exe`; Linux scans `/proc`; unknown/error fails closed).
3. `config/mxu-MaaPetit.json` already exists.
4. Values pass merged option schemas and `verify` regexes.
5. Previous config is backed up to `config/ai-backups/` (keeps 20), then replaced atomically via `os.replace()`.

## Tool Reference

| Tool | Mode | Arguments | Purpose |
| --- | --- | --- | --- |
| `get_setup_status` | Read | None | Returns version, `app_running`, `config_exists`, `can_write`, pages, and manual checks |
| `list_tasks` | Read | None | Lists user-visible tasks and pretasks (filters out `developer_only` and `HIDDEN_GROUPS`) |
| `get_task_options` | Read | `task` | Returns option schemas, choices, defaults, and current values for a task |
| `read_manual` | Read | `slug?`, `query?` | Lists manual index, reads by `slug`, or searches by keyword |
| `set_task_enabled` | Write | `task`, `enabled`, `page?` | Enables or disables a task on a config page |
| `add_task` | Write | `task`, `enabled?`, `page?` | Adds a task to a config page |
| `set_task_option` | Write | `option`, `value`, `page?` | Updates a task/global option (value shapes in [Interface & Task Schema](interface-schema.md#option-types--persistence)) |
| `set_game_keys` | Write | `keys`, `page?` | Batch-updates `GameKey_*` bindings |
