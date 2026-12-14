# Interface & Task Schema

MaaPetit uses MaaFramework ProjectInterface v2 (`interface_version: 2`). The root manifest is `interface.json`, splitting tasks and options into `tasks/*.json` and `options/*.json` loaded in `import` order.

## Imported Manifests

- List fields (`task`, `pretask`, `preset`, `global_option`, `setting`) append in `import` order.
- Dict fields (`option`) merge by key; later imports overwrite earlier keys of the same name.

| File | Top-level Keys | Contents |
| --- | --- | --- |
| [options/GameKeys.json](../../../options/GameKeys.json) | `global_option`, `setting`, `option` | Logical game keybinds and auto-dialogue branch policy |
| [options/Runtime.json](../../../options/Runtime.json) | `global_option`, `setting`, `option` | Focus-lost behavior, display profile, mouse motion, DirectML, reconnect |
| [tasks/StartGame.json](../../../tasks/StartGame.json) | `pretask`, `option` | `start_game` pretask (launcher launch and main-screen entry) |
| [tasks/Routine.json](../../../tasks/Routine.json) | `option`, `task` | Mail, events, footprints, encyclopedia, bazaar daily, auto-navigate, redeem codes |
| [tasks/Fishing.json](../../../tasks/Fishing.json) | `option`, `task` | Spot/coastal/bridge fishing plus `coastal_patrol_test`, `pier_bypass_test`, `inspect_daily_ui` |
| [tasks/Cooking.json](../../../tasks/Cooking.json) | `option`, `task` | `auto_cook` and `shop_bulk_buy` |
| [tasks/TreeChopping.json](../../../tasks/TreeChopping.json) | `option`, `task` | `tree_chopping` |
| [tasks/AutoRecovery.json](../../../tasks/AutoRecovery.json) | `option`, `task` | `auto_recovery` |
| [tasks/CloseGame.json](../../../tasks/CloseGame.json) | `option`, `task` | `close_game` |
| [tasks/Daily.json](../../../tasks/Daily.json) | `option`, `task` | Placeholder dev tasks (`daily_routine`, `crop_market_check`, `galactic_bazaar_daily`) |
| [tasks/Exploration.json](../../../tasks/Exploration.json) | `global_option`, `setting`, `option` | Resident Assist switches and pickup filter rules |
| [tasks/Presets.json](../../../tasks/Presets.json) | `preset` | Built-in presets for new config pages |

Refer directly to the JSON files and `resource/i18n/` for exact option keys, types, and defaults.

## Core `interface.json` Fields

- **Localization (`languages` + `$` keys)**: Keys starting with `$` resolve against `resource/i18n/zh_cn.json` or `en_us.json` (`zh_tw` falls back to `zh_cn`; `ja_jp`/`ko_kr` fall back to `en_us`). Verify with `uv run --frozen pytest tests/test_i18n_integrity.py`.
- **Controllers (`controller`)**: Declares Windows `petit_windows` (Win32 `FramePool`/`Seize`, wrapped with HDR `CustomController` when enabled) and Linux `petit_linux_gamescope`, `petit_linux_portal` (PipeWire + Libei/UInput). `display_short_side` is `720`.
- **Agent (`agent`)**: Uses `./python/python.exe` with `["-u", "-m", "maapetit.agent"]`. Off-Windows, `maa_agent.rs` falls back to `MAAPETIT_PYTHON`, `./python/bin/python3`, or `.venv/bin/python3`.
- **Groups (`group`)**: User-facing `routine`, `game_control`, `periodic`, `experimental`; dev-only `daily` and `developer` (tasks marked `"developer_only": true` are hidden by MCP).
- **Telemetry (`telemetry`)**: Release Sentry, failure upload, and coastal sample endpoints; disabled in dev builds.

## Built-in Presets (`tasks/Presets.json`)

5 presets are available for new pages (`start_game` attaches automatically by default):

- `DailyClaims`
- `Fishing`
- `CoastalFishing`
- `AutoCook`
- `BazaarBridgeFishing`

## Option Types & Persistence

Settings persist in `config/mxu-MaaPetit.json` (with pretask stored as `__MXU_PRETASK__start_game`):

| Type | MCP Value | `config/mxu-MaaPetit.json` Shape |
| --- | --- | --- |
| `switch` | `true` / `false` | `{"type": "switch", "value": true}` |
| `select` | `case.name` string | `{"type": "select", "caseName": "..."}` |
| `checkbox` | Array of `case.name` | `{"type": "checkbox", "caseNames": ["..."]}` |
| `input` / `hotkey` | `{field: string}` | `{"type": "input", "values": {"...": "..."}}` |
