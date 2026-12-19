# Interface & Task Schema

MaaPetit implements the MaaFramework ProjectInterface v2 contract split across a root `interface.json` manifest and modular fragments under `options/` and `tasks/` at the repository root.

> [!IMPORTANT]
> `tasks/*.json` and `options/*.json` sit at the repository root alongside `interface.json`, not inside `resource/`. Only `resource/i18n/*.json`, `resource/pipeline/*.json`, `resource/model/**`, and `resource/image/**` live under `resource/`.

## Root `interface.json` Structure

`interface.json` declares global metadata, controller bindings, resource bundles, the Python Agent process command, task groups, telemetry endpoints, and the `import` merge list.

| Field | Type | Value in `interface.json` | Purpose |
| --- | --- | --- | --- |
| `interface_version` | `number` | `2` | ProjectInterface schema version |
| `name` / `label` | `string` | `"MaaPetit"` | Project identifier and display name |
| `version` | `string` | `interface.json → version` (or current release) | Project & resource version used for release packages and delta patches |
| `welcome` / `description` / `contact` | `string` | `"$interface.welcome"`, etc. | Localized onboarding strings resolved from `languages` |
| `license` | `string` | `"AGPL-3.0-only AND LGPL-3.0-only AND Apache-2.0 AND MIT"` | Combined SPDX expression for bundled components |
| `github` | `string` | `"https://github.com/architect9331/MaaPetit"` | Upstream repository URL |
| `mirrorchyan_rid` | `string` | `"MaaPetit"` | MirrorChyan project identifier (`mirrorchyan_multiplatform: true`) |
| `auto_update_ui` / `auto_update_maafw` | `boolean` | `true` | Enables client UI and MaaFramework update checks |
| `icon` | `string` | `"resource/icon.png"` | Application icon relative to repository root |
| `agent_OS` | `string[]` | `["win", "linux", "mac"]` | Supported operating system targets |
| `languages` | `object` | `zh_cn`, `zh_tw`, `en_us`, `ja_jp`, `ko_kr`, `vi_vn` | Maps locale codes to translation JSON files |
| `controller` | `object[]` | `[petit_windows, petit_linux_gamescope, petit_linux_portal, petit_macos]` | Win32, Linux and macOS controller definitions (filtered by backend OS) |
| `resource` | `object[]` | `[default]` | Points MaaFramework at `./resource` for Windows, Linux and macOS controllers |
| `agent` | `object` | `child_exec`, `child_args` | Spawns `./python/python.exe -u -m maapetit.agent <socket_id>` (auto-resolved on Linux) |
| `group` | `object[]` | 6 task groups | UI grouping metadata (`routine`, `game_control`, `periodic`, `experimental`, `daily`, `developer`) |
| `telemetry` | `object` | `sentry` config | Production crash/trace DSN and diagnostic upload endpoints |
| `import` | `string[]` | Ordered fragment paths | Ordered list of `options/*.json` and `tasks/*.json` fragments |
| `task` | `object[]` | `[]` | Empty in root manifest; populated from `import` files |

### Controller Contracts (`petit_windows`, `petit_linux_gamescope`, `petit_linux_portal`, `petit_macos`)

`interface.json` declares one Windows controller, two Linux controllers and one macOS controller (the frontend removes incompatible controller types based on the backend OS):

```json
[
  {
    "name": "petit_windows",
    "label": "$controller.petit_windows.label",
    "description": "$controller.petit_windows.description",
    "type": "Win32",
    "display_short_side": 720,
    "permission_required": true,
    "win32": {
      "class_regex": "^(UnityWndClass|UnrealWindow)$",
      "window_regex": "^\\s*(Petit\\s*Planet|星布谷地)\\s*$",
      "screencap": "FramePool",
      "screencap_fallbacks": ["DXGI_DesktopDup_Window", "ScreenDC", "PrintWindow"],
      "mouse": "Seize",
      "keyboard": "Seize"
    }
  },
  {
    "name": "petit_linux_gamescope",
    "label": "$controller.petit_linux_gamescope.label",
    "description": "$controller.petit_linux_gamescope.description",
    "type": "Linux",
    "display_short_side": 720,
    "linux": {
      "screencap": "PipeWire",
      "pipewire_source": "Gamescope",
      "input": "Libei",
      "use_win32_vk_code": true
    }
  },
  {
    "name": "petit_linux_portal",
    "label": "$controller.petit_linux_portal.label",
    "description": "$controller.petit_linux_portal.description",
    "type": "Linux",
    "display_short_side": 720,
    "linux": {
      "screencap": "PipeWire",
      "pipewire_source": "Portal",
      "input": "UInput",
      "use_win32_vk_code": true
    }
  }
]
```

- `display_short_side: 720` instructs MaaFramework to scale captured frames so the shorter dimension equals `720` pixels (`1280x720` on `16:9` windows).
- On Windows, `permission_required: true` prompts elevation checks when the game runs as Administrator. When HDR capture (`hdrCaptureMode = auto` on an active HDR display, or `force`) is enabled in the desktop client, Rust wraps the underlying `Win32` controller with a `MaaCustomControllerCreate` proxy that replaces 8-bit `FramePool` capture with WGC FP16 + GPU tone mapping while forwarding `Seize` mouse and keyboard calls unchanged.
- On Linux, both controllers set `use_win32_vk_code: true` so MaaFramework translates Win32 virtual-key codes to Linux `evdev` keycodes; `petit_linux_gamescope` discovers Gamescope PipeWire + `libei` EIS sockets automatically, while `petit_linux_portal` opens an `xdg-desktop-portal` ScreenCast stream and sends input via `/dev/uinput`.
- On non-Windows hosts, when `agent.child_exec` (`"./python/python.exe"`) does not exist on disk, `maa_agent.rs` resolves the interpreter in order: `MAAPETIT_PYTHON` -> `./python/bin/python3` -> `./python/bin/python` -> `./.venv/bin/python3` -> `./venv/bin/python3` -> `python3` on `PATH`, preserving the Windows portable layout and HTTP trusted-agent allowlist.

The `petit_macos` controller uses ScreenCaptureKit and GlobalEvent with a 720 px short side and `./resource/platforms/macos` resources.

### Localization (`$i18n_key`) Resolution

`languages` maps each supported locale code to its own translation dictionary:

- `zh_cn` → `resource/i18n/zh_cn.json`
- `zh_tw` → `resource/i18n/zh_tw.json`
- `en_us` → `resource/i18n/en_us.json`
- `ja_jp` → `resource/i18n/ja_jp.json`
- `ko_kr` → `resource/i18n/ko_kr.json`
- `vi_vn` → `resource/i18n/vi_vn.json`

Any UI text field (`label`, `description`, `welcome`, `contact`, or `pattern_msg`) beginning with `$` is looked up by stripping the leading `$` and matching the exact key in the active locale file (for example, `"$task.claim_mail.label"` -> `"Claim Mailbox"` in `en_us.json`). If a key is missing in the dictionary, resolvers fall back to the stripped key literal, and `tests/test_i18n_integrity.py` fails CI on missing or orphan keys. `vi_vn.json` is community-maintained: CI only checks that its keys are referenced and that it contains no Chinese text, so missing Vietnamese keys fall back to the stripped key instead of failing the build.

## Task Groups & `HIDDEN_GROUPS`

`interface.json` defines six groups:

| Group `name` | English Label | Icon | Visibility |
| --- | --- | --- | --- |
| `routine` | Daily Claims & Navigation | `Gift` | User-visible |
| `periodic` | Fishing, Cooking & Chopping | `Compass` | User-visible |
| `game_control` | Game Launch & Exit | `Power` | User-visible |
| `experimental` | Experimental Tasks | `FlaskConical` | Visible to all users |
| `daily` | Daily Placeholders | `Calendar` | Development placeholders (`tasks/Daily.json`) |
| `developer` | Developer Diagnostics | `Wrench` | Hidden (`HIDDEN_GROUPS`) |

Both the client task picker and `src/maapetit/mcp.py` exclude tasks marked `developer_only: true`, `entry == "MaaPetit_RouteTest"`, or whose `group` intersects:

```python
HIDDEN_GROUPS = {"developer", "developer_zhaoxi", "developer_xinghai"}
```

Hidden/developer tasks exist for developer testing and manual UI snapshot calibration (such as `coastal_patrol_test`, `inspect_daily_ui`, and in-development `tasks/Daily.json` entries) and are excluded from `get_setup_status`, `list_tasks`, `get_task_options`, `add_task`, `set_task_enabled`, and `set_task_option`.

## Fragment Merge Order

| Fragment | Fields |
| --- | --- |
| `options/GameKeys.json` | `global_option`, `setting`, `option` |
| `options/Runtime.json` | `global_option`, `setting`, `option` |
| `options/Gathering.json` | `option` |
| `options/MacOSHost.json` | `global_option`, `setting`, `option` |
| `tasks/StartGame.json` | `pretask`, `option` |
| `tasks/Routine.json` | `option`, `task` |
| `tasks/Fishing.json` | `option`, `task` |
| `tasks/GlenSell.json` | `option`, `task` |
| `tasks/ShopItemScan.json` | `option`, `task` |
| `tasks/Cooking.json` | `option`, `task` |
| `tasks/TreeChopping.json` | `option`, `task` |
| `tasks/CloseGame.json` | `option`, `task` |
| `tasks/Daily.json` | `option`, `task` |
| `tasks/Exploration.json` | `global_option`, `setting`, `option` |
| `tasks/Gathering.json` | `task` |
| `tasks/Navigation.json` | `option`, `task` |
| `tasks/Presets.json` | `preset` |
| `tasks/AutoRecovery.json` | `task`, `option` |
| `tasks/CustomMovement.json` | `task`, `option` |

## Pretasks & Tasks Reference

| Name | Label | Fragment | Type | Entry | Options |
| --- | --- | --- | --- | --- | --- |
| `start_game` | Launch Game | `tasks/StartGame.json` | pretask | `MaaPetit_StartGame` | `StartGameProgram`, `StartGameTimeout` |
| `start_game_macos` | Launch Game | `tasks/StartGame.json` | pretask | `MaaPetit_StartGame` | `StartGameProgram`, `StartGameTimeout` |
| `claim_mail` | Claim Mailbox | `tasks/Routine.json` | task | `MaaPetit_ClaimMail` | `Mail_DeleteRead` |
| `claim_events` | Event Center Check-In & Rewards | `tasks/Routine.json` | task | `MaaPetit_ClaimEvents` | — |
| `claim_footprints` | Claim Loomi Footprints | `tasks/Routine.json` | task | `MaaPetit_ClaimFootprints` | — |
| `claim_encyclopedia` | Claim Encyclopedia | `tasks/Routine.json` | task | `MaaPetit_ClaimEncyclopedia` | — |
| `claim_bazaar_daily` | Galactic Bazaar · Daily Social | `tasks/Routine.json` | task | `MaaPetit_ClaimBazaarDaily` | — |
| `auto_navigate` | Auto-Navigate (Galactic Bazaar / Neighbors) | `tasks/Routine.json` | task | `MaaPetit_AutoNavigate` | `Nav_Mode`, `Nav_CustomNpc` |
| `npc_chat` | Auto-Chat with Neighbor | `tasks/Routine.json` | task | `MaaPetit_NpcChat` | `NpcChat_Target`, `NpcChat_CustomName`, `NpcChat_Rounds`, `NpcChat_NavMode` |
| `star_visit` | Visit by Star Code | `tasks/Routine.json` | task | `MaaPetit_StarVisit` | `StarVisit_Code` |
| `redeem_codes` | Redeem Gift Codes | `tasks/Routine.json` | task | `MaaPetit_RedeemCodes` | `Redeem_UseBuiltin`, `Redeem_Codes` |
| `fishing_coastal` | Coastal Patrol Auto-Fishing | `tasks/Fishing.json` | task | `MaaPetit_CoastalFishing` | `CoastalFishing_MaxCatches`, `CoastalFishing_CustomStop`, `CoastalFishing_NoCatchStop`, `CoastalFishing_AutoRecover`, `CoastalFishing_IntervalNotify`, `SharedFishing_NoCatchNotify`, `CoastalFishing_TargetQuality`, `CoastalFishing_CastStrategy`, `CoastalFishing_PierBypassMode`, `CoastalFishing_SprintMode`, `CoastalFishing_AutoEat`, `CoastalFishing_RecordHarvest`, `CoastalFishing_AutoRadiantScreenshot`, `CoastalFishing_AutoClaimFootprints` |
| `fishing_bazaar_bridge` | Galactic Bazaar Bridge Auto-Fishing | `tasks/Fishing.json` | task | `MaaPetit_BazaarBridgeFishing` | `BazaarFishing_MaxCatches`, `BazaarFishing_AvoidCompetition`, `BazaarFishing_IntervalNotify`, `SharedFishing_NoCatchNotify`, `BazaarFishing_AutoEat`, `BazaarFishing_RecordHarvest` |
| `fishing_inland_lake` | Pond Auto-Fishing | `tasks/Fishing.json` | task | `MaaPetit_InlandLakeFishing` | `InlandLakeFishing_MaxCatches`, `InlandLakeFishing_CustomStop`, `InlandLakeFishing_IntervalNotify`, `SharedFishing_NoCatchNotify`, `InlandLakeFishing_NoCatchStop`, `InlandLakeFishing_TargetQuality`, `InlandLakeFishing_PatrolStrategy`, `InlandLakeFishing_CastStrategy`, `InlandLakeFishing_LineModel`, `InlandLakeFishing_RouteEndMode`, `InlandLakeFishing_EnableSprint`, `InlandLakeFishing_SunHours`, `InlandLakeFishing_AutoEat`, `InlandLakeFishing_RecordHarvest`, `InlandLakeFishing_AutoRadiantScreenshot`, `InlandLakeFishing_AutoClaimFootprints`, `InlandLakeFishing_KnockSound` |
| `coastal_patrol_test` | Coastal Patrol Stress Test (No Fishing) | `tasks/Fishing.json` | task | `MaaPetit_CoastalPatrolTest` | `CoastalPatrolTest_Profile` |
| `pier_bypass_test` | Wooden Pier Round-Trip Test (No Fishing) | `tasks/Fishing.json` | task | `MaaPetit_PierBypassTest` | `PierBypassTest_Mode`, `PierBypassTest_PostPassDistance` |
| `inspect_daily_ui` | Export UI Capture & OCR Calibration | `tasks/Fishing.json` | task | `MaaPetit_InspectUI` | `Inspect_Tag` |
| `glen_auto_select_daily_fish` | Glen Shop Auto-Select Today's Fish | `tasks/GlenSell.json` | task | `MaaPetit_GlenAutoSelectDailyFish` | `GlenSell_QuotaMode`, `GlenSell_ExcludeUndonated`, `GlenSell_ExcludeRadiant`, `GlenSell_ReserveCount` |
| `shop_item_scan` | Glenn Shop Item Recognition | `tasks/ShopItemScan.json` | task | `MaaPetit_ShopItemScan` | `ShopItemScan_PublishIdentity` |
| `recipe_explore` | Recipe discovery and hints | `tasks/Cooking.json` | task | `MaaPetit_RecipeExplore` | `RecipeExplore_Mode`, `RecipeExplore_MaxQuality`, `RecipeExplore_Reserve`, `RecipeExplore_MaxRuns`, `RecipeExplore_ConfirmRare`, `RecipeExplore_Rescan` |
| `auto_cook` | Auto-Cooking | `tasks/Cooking.json` | task | `MaaPetit_AutoCook` | `AutoCook_MaxQuality`, `AutoCook_MaxBatch`, `AutoCook_MaxRounds`, `AutoCook_MiracleFeastScreenshot` |
| `shop_bulk_buy` | Shop Bulk Buy Ingredients | `tasks/Cooking.json` | task | `MaaPetit_ShopBulkBuy` | `ShopBuy_Items`, `ShopBuy_Loops` |
| `tree_chopping` | Auto Tree Chopping | `tasks/TreeChopping.json` | task | `MaaPetit_TreeChopping` | `TreeChopping_Route`, `TreeChopping_IntervalNotify` |
| `close_game` | Close Game | `tasks/CloseGame.json` | task | `MaaPetit_CloseGame` | `CloseGame_Mode` |
| `daily_routine` | All-in-One Daily Routine (Dev Placeholder) | `tasks/Daily.json` | task | `MaaPetit_DailyRoutine` | `Daily_Modules`, `Daily_T1_Modules`, `Daily_T2_Modules`, `Daily_BuyStarAnchors`, `Daily_CropMarketMinRatio`, `Daily_StarExpressMaxOrders`, `Daily_ReturnHome`, `Daily_SkipCompletedToday`, `Daily_LittleCornerBrowseCount`, `Daily_DeleteReadMail`, `GameKey_Phone`, `GameKey_Map`, `GameKey_Backpack`, `GameKey_Interact` |
| `crop_market_check` | Glenn's Market Price Check & Sell (Dev Placeholder) | `tasks/Daily.json` | task | `MaaPetit_CropMarket` | `Daily_CropMarketMinRatio`, `GameKey_Map`, `GameKey_Interact` |
| `galactic_bazaar_daily` | Galactic Bazaar Daily Social (Dev Placeholder) | `tasks/Daily.json` | task | `MaaPetit_GalacticBazaar` | `GameKey_Map`, `GameKey_Phone` |
| `island_map_init` | Island Map Init / Rebuild (Automated Scan) | `tasks/Gathering.json` | task | `MaaPetit_IslandMapInit` | `MapSource`, `FlatMapDir`, `GameCacheRoot`, `IslandMap_PreserveOverrides`, `IslandMap_ExportDiagnostic` |
| `island_map_update` | Island Map Update (Automated Incremental Scan) | `tasks/Gathering.json` | task | `MaaPetit_IslandMapUpdate` | `IslandMap_ExportDiagnostic` |
| `map_player_locate` | Map Player Locator Test | `tasks/Navigation.json` | task | `MaaPetit_MapPlayerLocate` | `MapLocate_TargetName`, `MapLocate_CloseOnFinish` |
| `minimap_goto` | Minimap Point-to-Point Navigation Test | `tasks/Navigation.json` | task | `MaaPetit_MinimapGoto` | — |
| `coastal_route_test` | Auto Coastal Patrol Route & Sea-Facing Walk Test | `tasks/Navigation.json` | task | `MaaPetit_CoastalRouteTest` | — |
| `auto_recovery` | Auto-Recovery | `tasks/AutoRecovery.json` | task | `MaaPetit_AutoRecovery` | `AutoRecovery_UseStarCode`, `AutoRecovery_CustomMovement` |
| `custom_movement` | Custom Movement | `tasks/CustomMovement.json` | task | `MaaPetit_CustomMovement` | `CustomMovement_Movements` |

## Presets Reference

| Preset | Label | Tasks |
| --- | --- | --- |
| `DailyClaims` | Daily Claims | `claim_mail`, `claim_events`, `claim_footprints`, `claim_encyclopedia`, `close_game` |
| `CoastalFishing` | Coastal Patrol Fishing | `fishing_coastal`, `close_game` |
| `AutoCook` | Auto-Cooking | `auto_cook`, `close_game` |
| `TreeChopping` | Auto Tree Chopping | `tree_chopping`, `close_game` |
| `BazaarBridgeFishing` | Bazaar Bridge Fishing | `fishing_bazaar_bridge`, `close_game` |
| `InlandLakeFishing` | Pond Auto-Fishing | `fishing_inland_lake`, `close_game` |

## Option Types & Stored Config Representation

Each entry in an `option` map uses one of four schema types (`select` is assumed if `type` is omitted; `ai/mcp_server.py` also accepts `hotkey` objects following the `input` field layout):

| Schema `type` | Schema Fields | Stored Shape in `config/mxu-MaaPetit.json` | `pipeline_override` Mechanism |
| --- | --- | --- | --- |
| `select` | `default_case` (`string`), `cases[]` (`name`, `label`, optional child `option[]`, `pipeline_override`) | `{"type": "select", "caseName": "<case>"}` | Applies the selected case's `pipeline_override` |
| `switch` | `default_case` (`"Yes"` or `"No"`), `cases[]` (`Yes` / `No` with `pipeline_override`) | `{"type": "switch", "value": true \| false}` | UI & MCP store boolean `value` and map `true -> "Yes"`, `false -> "No"` when applying case overrides |
| `checkbox` | `default_case` (`string[]`), `cases[]` (`name`, `label`, `pipeline_override`) | `{"type": "checkbox", "caseNames": ["..."]}` | Merges `pipeline_override` blocks from every checked case in order |
| `input` | `inputs[]` (`name`, `label`, `default`, optional `pipeline_type`, regex `verify`, `pattern_msg`), optional `min_filled`, `min_filled_msg`, `pipeline_override` | `{"type": "input", "values": {"<field>": "<text>"}}` | Interpolates `{field_name}` placeholders inside the option's `pipeline_override` (`pipeline_type: "int"` falls back to `0` when empty; `verify` checks non-empty values when `min_filled > 0`) |

Cases on `select` and `switch` options can declare nested `option: ["ChildOptionKey"]` arrays (for example, `Nav_Mode` case `custom` reveals `Nav_CustomNpc`, and `CoastalFishing_CustomStop` case `Yes` reveals `CoastalFishing_CustomStopLimits`). Resolvers traverse nested `cases[].option` recursively when collecting a task's valid option keys.

## Global, Setting & Resident Assist Options

Task bindings override shared keys in `globalOptionValues`. Resident Assist uses a dedicated panel.

| Section | Label | Options |
| --- | --- | --- |
| `game_keys` | Game Keybinds & Dialogue Assist | `GameKey_Skip`, `GameKey_Phone`, `GameKey_Map`, `GameKey_Backpack`, `GameKey_Interact`, `AssistDialogueChoice`, `AssistDialogueChoiceSkipNpc`, `AssistDialogueChoiceBlacklist` |
| `game_engine` | Display & Vision Engine | `GameDisplayProfile`, `DirectMLAcceleration`, `PlayerPositionCalibration` |
| `task_behavior` | Task Execution Policy | `FocusLostBehavior`, `TaskKeepAwake`, `TaskUidMask`, `MouseMotionSpeed`, `NetworkReconnect` |
| `macos_host` | macOS Game Host | `MacOSHost` |
| `pickup_assist` | Auto-Pickup Filter | `AssistPickupMode`, `AssistPickupAllowPick`, `AssistPickupAllowHarvest`, `AssistPickupAllowSnowball`, `AssistPickupAllowOpen`, `AssistPickupWhitelist`, `AssistPickupBlacklist` |

## Task-Specific Options Reference
#### options/GameKeys.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `AssistDialogueChoice` | Auto-Dialogue Choice Strategy | select | first | `first`, `single`, `pause` |
| `AssistDialogueChoiceSkipNpc` | Avoid Neighbor & Function Menus by Default | switch | Yes | `Yes`, `No` |
| `AssistDialogueChoiceBlacklist` | Dialogue Choice Exclusion Keywords (Blacklist) | input | — | `keywords` |
| `GameKey_Skip` | Auto-Dialogue Advance Key | select | f | `f`, `space`, `mouse_left` |
| `GameKey_Phone` | Phone Key | select | esc | `esc`, `tab`, `p`, `f1` |
| `GameKey_Map` | Map Key | select | m | `m`, `tab`, `g` |
| `GameKey_Backpack` | Backpack Key | select | e | `e`, `b`, `i`, `tab` |
| `GameKey_Interact` | Interact Key | select | f | `f`, `e` |

#### options/Runtime.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `FocusLostBehavior` | When Game Loses Focus | select | Pause | `Pause`, `Return`, `Background` |
| `TaskKeepAwake` | Prevent sleep while tasks run | select | System | `Off`, `System`, `Display` |
| `TaskUidMask` | Hide UID | switch | Yes | `Yes`, `No` |
| `GameDisplayProfile` | Game Display Profile | select | Windowed16x9 | `Windowed16x9`, `Fullscreen16x10`, `Ultrawide` |
| `MouseMotionSpeed` | Mouse/Camera Motion Style | select | Instant | `Instant`, `Brisk`, `Natural`, `Relaxed` |
| `DirectMLAcceleration` | DirectML GPU Inference | switch | No | `Yes`, `No` |
| `NetworkReconnect` | Auto-Reconnect on Network Disconnect | switch | Yes | `Yes`, `No` |
| `NetworkReconnectLimits` | Network Reconnect Limits | input | — | `max_retries`, `max_wait_seconds` |
| `PlayerPositionCalibration` | Live Position Calibration | select | ImageRecognition | `ImageRecognition`, `AxisIntersection` |

#### options/Gathering.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `MapSource` | Map Source | select | pano | `pano`, `flat`, `game_cache`, `flat_cache` |
| `FlatMapDir` | Flat map directory | input | — | `path` |
| `GameCacheRoot` | Game cache root | input | — | `path` |
| `IslandMap_PreserveOverrides` | Preserve Overrides on Rebuild | switch | Yes | `Yes`, `No` |
| `IslandMap_ExportDiagnostic` | Export Diagnostic Map | switch | Yes | `Yes`, `No` |

#### options/MacOSHost.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `MacOSHost` | macOS Game Host | select | macgacha | `macgacha` |
| `MacGacha` | MacGacha Settings | input | — | `app`, `game_id`, `data_dir` |

#### tasks/StartGame.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `StartGameProgram` | Official Launcher Path | input | — | `path` |
| `StartGameTimeout` | Launch Timeout (seconds) | input | — | `seconds` |

#### tasks/Routine.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `Mail_DeleteRead` | Delete Read Mail After Claiming | select | keep | `keep`, `delete` |
| `Redeem_UseBuiltin` | Auto-Fetch Online Gift Codes | switch | Yes | `Yes`, `No` |
| `StarVisit_Code` | Destination Star Code | input | — | `star_code` |
| `Redeem_Codes` | Custom Gift Codes | input | — | `codes` |
| `Nav_Mode` | Navigation Target | select | bazaar | `bazaar`, `aisashani`, `custom` |
| `Nav_CustomNpc` | Custom Neighbor Name | input | — | `npc_name` |
| `NpcChat_Target` | Target Neighbor | select | yunguo | `yunguo`, `mianduoli`, `huanxue`, `yizuoqi`, `duojielang`, `manman`, `rebeier`, `heyu`, `safeili`, `hapeinuo`, `tika`, `naleina`, `bayan`, `aisashani`, `mobai`, `gelian`, `moersi`, `custom` |
| `NpcChat_CustomName` | Custom Neighbor Name | input | — | `custom_name` |
| `NpcChat_Rounds` | Chat Rounds | select | rounds_5 | `rounds_1`, `rounds_3`, `rounds_5`, `rounds_10`, `rounds_20`, `rounds_50`, `rounds_0` |
| `NpcChat_NavMode` | Locate Mode | select | auto | `auto`, `nearby_only` |

#### tasks/Fishing.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `CoastalFishing_MaxCatches` | Target Catch Count | select | unlimited | `unlimited`, `20`, `50`, `100` |
| `CoastalFishing_CustomStop` | Custom Stop Condition | switch | No | `Yes`, `No` |
| `CoastalFishing_CustomStopLimits` | Stop Thresholds (Fill at Least One) | input | — | `target_catches`, `max_duration_minutes` |
| `SharedFishing_NoCatchNotify` | Alert after 5 minutes without a catch | switch | No | `Yes`, `No` |
| `CoastalFishing_IntervalNotify` | Interval notifications | switch | No | `Yes`, `No` |
| `CoastalFishing_IntervalMinutes` | Notification interval (minutes) | input | — | `minutes` |
| `CoastalFishing_NoCatchStop` | Stop When No Fish Are Caught | input | — | `minutes` |
| `CoastalFishing_AutoEat` | Auto-Eat Food at 0 Stamina | switch | Yes | `Yes`, `No` |
| `CoastalFishing_RecordHarvest` | Log Caught Fish Names | switch | Yes | `Yes`, `No` |
| `CoastalFishing_AutoRecover` | Recover on lost coast or no-catch timeout | switch | No | `Yes`, `No` |
| `CoastalFishing_UseStarCode` | Use a Star Code for Auto-Recovery | switch | No | `Yes`, `No` |
| `CoastalFishing_StarCode` | Destination Star Code | input | — | `star_code` |
| `CoastalFishing_AutoRadiantScreenshot` | Auto-save Radiant Catch Screenshots | switch | No | `Yes`, `No` |
| `CoastalFishing_RadiantScreenshotDir` | Screenshot Folder | input | — | `directory` |
| `CoastalFishing_RadiantScreenshotMaskUid` | Hide UID in Screenshots | switch | Yes | `Yes`, `No` |
| `CoastalFishing_AutoClaimFootprints` | Auto-Claim Loomi Footprints | switch | No | `Yes`, `No` |
| `CoastalFishing_AutoClaimFootprintsMode` | Footprints Claim Strategy | select | realtime | `realtime`, `scheduled` |
| `CoastalFishing_AutoClaimFootprintsTime` | Daily Claim Time (UTC+8) | input | — | `time` |
| `CoastalFishing_TargetQuality` | Fish Shadow Priority | select | all | `all`, `gold_priority`, `gold_only` |
| `CoastalFishing_MotionLead` | Fish Motion Prediction | switch | No | `Yes`, `No` |
| `CoastalFishing_CastStrategy` | Cast Strategy | select | flick_cast | `flick_cast`, `center_recheck`, `adaptive_flick`, `independent_reticle` |
| `CoastalFishing_PierBypassMode` | Pier Bypass Mode | select | contour_2d | `contour_2d`, `3dof` |
| `CoastalFishing_SprintMode` | Patrol Sprint Mode | select | smart | `smart`, `always` |
| `BazaarFishing_MaxCatches` | Target Catch Count | select | unlimited | `unlimited`, `20`, `50`, `100` |
| `BazaarFishing_AutoEat` | Auto-Eat Food at 0 Stamina | switch | Yes | `Yes`, `No` |
| `BazaarFishing_IntervalNotify` | Interval notifications | switch | No | `Yes`, `No` |
| `BazaarFishing_IntervalMinutes` | Notification interval (minutes) | input | — | `minutes` |
| `BazaarFishing_RecordHarvest` | Log Caught Fish Names | switch | Yes | `Yes`, `No` |
| `BazaarFishing_AvoidCompetition` | Avoid Stealing Fish | switch | Yes | `Yes`, `No` |
| `InlandLakeFishing_MaxCatches` | Target Catch Count | select | unlimited | `unlimited`, `20`, `50`, `100` |
| `InlandLakeFishing_CustomStop` | Custom Stop Condition | switch | No | `Yes`, `No` |
| `InlandLakeFishing_CustomStopLimits` | Stop Thresholds (Fill at Least One) | input | — | `target_catches`, `max_duration_minutes` |
| `InlandLakeFishing_IntervalNotify` | Interval notifications | switch | No | `Yes`, `No` |
| `InlandLakeFishing_IntervalMinutes` | Notification interval (minutes) | input | — | `minutes` |
| `InlandLakeFishing_NoCatchStop` | Stop When No Fish Are Caught | input | — | `minutes` |
| `InlandLakeFishing_TargetQuality` | Fish Shadow Priority | select | all | `all`, `gold_priority`, `gold_only` |
| `InlandLakeFishing_PatrolStrategy` | Route Strategy | select | white_line | `white_line`, `white_line_legacy`, `water_edge`, `inner_bank` |
| `InlandLakeFishing_MotionLead` | Fish Motion Prediction | switch | No | `Yes`, `No` |
| `InlandLakeFishing_CastStrategy` | Cast Strategy | select | predictive_flick | `predictive_flick`, `flick_cast`, `center_recheck`, `adaptive_flick`, `independent_reticle` |
| `InlandLakeFishing_LineModel` | White-Line Patrol Model | select | v7 | `v7`, `v6`, `v4` |
| `InlandLakeFishing_RouteEndMode` | Route Dead-End Behavior | select | turnaround | `turnaround`, `stop` |
| `InlandLakeFishing_EnableSprint` | Auto-Sprint on Patrol | switch | Yes | `Yes`, `No` |
| `InlandLakeFishing_SunHours` | In-game Daylight (Sunrise / Sunset) | input | — | `sunrise`, `sunset` |
| `InlandLakeFishing_AutoEat` | Auto-Eat Food at 0 Stamina | switch | Yes | `Yes`, `No` |
| `InlandLakeFishing_RecordHarvest` | Log Caught Fish Names | switch | Yes | `Yes`, `No` |
| `InlandLakeFishing_AutoRadiantScreenshot` | Auto-save Radiant Catch Screenshots | switch | No | `Yes`, `No` |
| `InlandLakeFishing_RadiantScreenshotDir` | Screenshot Folder | input | — | `directory` |
| `InlandLakeFishing_RadiantScreenshotMaskUid` | Hide UID in Screenshots | switch | Yes | `Yes`, `No` |
| `InlandLakeFishing_KnockSound` | Hook-Knock Sound Detection (Re-cast When No Knock Before Timeout) | switch | No | `Yes`, `No` |
| `InlandLakeFishing_KnockSoundWait` | Knock-Sound Wait Time (Seconds) | input | — | `seconds` |
| `InlandLakeFishing_AutoClaimFootprints` | Auto-Claim Loomi Footprints | switch | No | `Yes`, `No` |
| `InlandLakeFishing_AutoClaimFootprintsMode` | Footprints Claim Strategy | select | realtime | `realtime`, `scheduled` |
| `InlandLakeFishing_AutoClaimFootprintsTime` | Daily Claim Time (UTC+8) | input | — | `time` |
| `CoastalPatrolTest_Profile` | Patrol & Bypass Rule Set | select | contour_2d | `contour_2d`, `contour_2d_walk`, `current`, `no_sprint`, `v0118`, `v0117` |
| `PierBypassTest_Mode` | Pier Bypass Mode | select | contour_2d | `contour_2d`, `3dof` |
| `PierBypassTest_PostPassDistance` | Post-Pier Run-Out Duration | select | normal | `short`, `normal`, `long` |
| `Inspect_Tag` | Capture Tag | input | — | `tag` |
| `CoastalFishing_CastAimAutoCalibrate` | Auto-calibrate casting on first use | switch | Yes | `Yes`, `No` |
| `InlandLakeFishing_CastAimAutoCalibrate` | Auto-calibrate casting on first use | switch | Yes | `Yes`, `No` |
| `CoastalFishing_CastAimAdaptivePredict` | Lead for moving fish | switch | Yes | `Yes`, `No` |
| `InlandLakeFishing_CastAimAdaptivePredict` | Lead for moving fish | switch | Yes | `Yes`, `No` |

#### tasks/GlenSell.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `GlenSell_QuotaMode` | Selection Quota Mode | select | today_quota | `today_quota`, `unlimited`, `all_species` |
| `GlenSell_ExcludeUndonated` | Exclude Undonated Creatures | switch | Yes | `Yes`, `No` |
| `GlenSell_ExcludeRadiant` | Exclude Radiant Individuals | switch | Yes | `Yes`, `No` |
| `GlenSell_ReserveCount` | Inventory Reserve Count | input | — | `reserve_count` |

#### tasks/ShopItemScan.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `ShopItemScan_PublishIdentity` | Aggregator Publish Identity | input | — | `author_name`, `star_code`, `author_uid` |

#### tasks/Cooking.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `RecipeExplore_Mode` | Scope | select | hint | `hint`, `current`, `pending`, `catalog` |
| `RecipeExplore_Reserve` | Reserve per stack | input | — | `reserve` |
| `RecipeExplore_MaxRuns` | Max cooking attempts per run | input | — | `max_runs` |
| `RecipeExplore_ConfirmRare` | Allow automatic use of purple and gold ingredients | switch | No | `Yes`, `No` |
| `RecipeExplore_Rescan` | Rescan before free cooking | switch | No | `Yes`, `No` |
| `RecipeExplore_MaxQuality` | Ingredient quality limit | select | blue | `white`, `blue`, `purple`, `gold` |
| `AutoCook_MaxQuality` | Ingredient Quality Range | select | blue | `white`, `blue`, `purple`, `gold` |
| `AutoCook_MaxBatch` | Auto-Max Batch Quantity per Round (5x) | switch | Yes | `Yes`, `No` |
| `AutoCook_MaxRounds` | Max Cooking Rounds | select | unlimited | `unlimited`, `5`, `10`, `20`, `50`, `custom` |
| `AutoCook_CustomRounds` | Custom Cooking Rounds | input | — | `rounds` |
| `AutoCook_MiracleFeastScreenshot` | Auto-save Miracle Feast Screenshots | switch | No | `Yes`, `No` |
| `AutoCook_MiracleFeastScreenshotDir` | Screenshot Folder | input | — | `directory` |
| `AutoCook_MiracleFeastScreenshotMaskUid` | Hide UID in Screenshots | switch | Yes | `Yes`, `No` |
| `ShopBuy_Items` | Ingredients to Buy | checkbox | ['meat', 'egg', 'milk'] | `meat`, `egg`, `milk` |
| `ShopBuy_Loops` | Loops Per Ingredient | select | 10 | `5`, `10`, `20`, `30`, `50`, `custom` |
| `ShopBuy_CustomLoops` | Custom Loop Count | input | — | `custom_loops` |

#### tasks/TreeChopping.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `TreeChopping_IntervalNotify` | Interval notifications | switch | No | `Yes`, `No` |
| `TreeChopping_IntervalMinutes` | Notification interval (minutes) | input | — | `minutes` |
| `TreeChopping_Route` | Route Layout | select | line | `line`, `low_angle_backward`, `blind`, `orchard_select` |
| `TreeChopping_LowAnglePitchUp` | Low-Angle Normalized Pitch (0–1) | input | — | `pitch_u` |
| `TreeChopping_ChopHold` | Swing Hold Time (s) | input | — | `seconds` |
| `TreeChopping_LineWalk` | Walking Mode | select | forward | `forward`, `side_left`, `side_right` |
| `TreeChopping_SunHours` | In-game Daylight (Sunrise / Sunset) | input | — | `sunrise`, `sunset` |
| `TreeChopping_AutoPickup` | Auto Pickup | switch | Yes | `Yes`, `No` |
| `TreeChopping_AutoEat` | Auto-Eat Food at 0 Stamina | switch | Yes | `Yes`, `No` |
| `TreeChopping_BlindSide` | First column side | select | right | `right`, `left` |
| `TreeChopping_BlindLayout` | Grid and route | input | — | `rows`, `columns`, `spacing`, `across`, `bridge` |
| `TreeChopping_BlindTiming` | Key holds (ms) | input | — | `up_ms`, `down_ms`, `side_ms`, `turn_ms`, `pickup_ms` |
| `TreeChopping_BlindWait` | Chop and pickup delays (ms) | input | — | `turn_wait_ms`, `face_wait_ms`, `pickup_wait_ms` |
| `TreeChopping_BlindChopHold` | Swing Hold Time (s) | input | — | `seconds` |
| `TreeChopping_OrchardCode` | Select trees or scan | input | — | `code` |
| `TreeChopping_OrchardHeading` | Camera direction | select | north | `north`, `south` |

#### tasks/CloseGame.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `CloseGame_Mode` | Close Method | select | graceful_then_force | `graceful_then_force`, `graceful_only` |

#### tasks/Daily.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `Daily_Modules` | T0 Core Check-Ins (UI Only) | checkbox | ['vip_card', 'activity_center', 'daily_shop', 'little_corner', 'letter_box', 'lemi_footprints'] | `vip_card`, `activity_center`, `daily_shop`, `little_corner`, `letter_box`, `lemi_footprints` |
| `Daily_T1_Modules` | T1 Extended Daily Tasks | checkbox | ['scarecrow_farm', 'star_express', 'crop_market', 'galactic_bazaar', 'footprint_router'] | `scarecrow_farm`, `star_express`, `crop_market`, `galactic_bazaar`, `footprint_router` |
| `Daily_T2_Modules` | T2 Optional Spot Extensions | checkbox | [] | `rebel_stone`, `npc_social`, `luca_tree` |
| `Daily_BuyStarAnchors` | Daily Star Anchor Purchase Limit | select | 0 | `0`, `1`, `3` |
| `Daily_CropMarketMinRatio` | Glenn's Market Auto-Sell Threshold | select | 0 | `0`, `150`, `200` |
| `Daily_StarExpressMaxOrders` | Star Express Max Local Orders | select | 3 | `1`, `2`, `3` |
| `Daily_ReturnHome` | Verify Main Screen Before Running | switch | Yes | `Yes`, `No` |
| `Daily_SkipCompletedToday` | Skip Tasks Completed Today | switch | No | `Yes`, `No` |
| `Daily_LittleCornerBrowseCount` | Little Corner Browse Swipes | select | 5 | `3`, `5`, `8` |
| `Daily_DeleteReadMail` | Delete Read Mail After Claiming | switch | No | `Yes`, `No` |

#### tasks/Exploration.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `AssistPickupMode` | Auto-Pickup Action Mode | select | tap | `tap`, `hold`, `step_forward` |
| `AssistPickupAllowPick` | Standard Pickup ([F] Pick up) | switch | Yes | `Yes`, `No` |
| `AssistPickupAllowHarvest` | Harvest Mature Crops ([F] Harvest) | switch | No | `Yes`, `No` |
| `AssistPickupAllowSnowball` | Pick Up Snowballs ([F] Pick Up Snowball) | switch | No | `Yes`, `No` |
| `AssistPickupAllowOpen` | Open Chests ([F] Open) | switch | No | `Yes`, `No` |
| `AssistPickupBlacklist` | Auto-Pickup Exclusion Keywords (Blacklist) | input | — | `keywords` |
| `AssistPickupWhitelist` | Auto-Pickup Extra Trigger Keywords (Whitelist) | input | — | `keywords` |
| `AssistDialogue` | Auto-Dialogue | switch | Yes | `Yes`, `No` |
| `AssistPickup` | Auto-Pickup | switch | No | `Yes`, `No` |
| `AssistFishing` | Auto-Reel Fishing | switch | No | `Yes`, `No` |
| `AssistAutoEat` | Auto-Eat Food | switch | No | `Yes`, `No` |
| `AssistAutoJump` | Auto-Jump | switch | No | `Yes`, `No` |
| `AssistAutoSprint` | Auto-Sprint | switch | No | `Yes`, `No` |
| `AssistAutoCatch` | Auto-Clamming | switch | No | `Yes`, `No` |
| `AssistAutoBug` | Auto-Bug Catching | switch | No | `Yes`, `No` |
| `AssistHarvestStats` | Resident Harvest Stats | switch | Yes | `Yes`, `No` |
| `AssistRhythm` | Auto-Rhythm Challenge | switch | No | `Yes`, `No` |
| `AssistCooking` | Cooking Assist | switch | No | `Yes`, `No` |
| `AssistCrafting` | Crafting Assist | switch | No | `Yes`, `No` |
| `AssistFootprints` | Footprints Auto-Claim | switch | No | `Yes`, `No` |
| `AssistEncyclopedia` | Encyclopedia Auto-Claim | switch | No | `Yes`, `No` |

#### tasks/Navigation.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `MapLocate_TargetName` | Target Player Name (Optional) | input | — | `target_name` |
| `MapLocate_CloseOnFinish` | Close Map on Finish | switch | No | `Yes`, `No` |

#### tasks/AutoRecovery.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `AutoRecovery_UseStarCode` | Use a Star Code for Auto-Recovery | switch | No | `Yes`, `No` |
| `AutoRecovery_StarCode` | Destination Star Code | input | — | `star_code` |
| `AutoRecovery_CustomMovement` | Custom Movement After Returning Home | switch | Yes | `Yes`, `No` |
| `AutoRecovery_Movements` | Movement Steps | input | — | `steps` |

#### tasks/CustomMovement.json

| Key | Label | Type | Default case | Cases or inputs |
| --- | --- | --- | --- | --- |
| `CustomMovement_Movements` | Movement Steps | input | — | `steps` |
