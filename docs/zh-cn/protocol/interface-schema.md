# Interface 与任务配置

MaaPetit 采用 MaaFramework ProjectInterface v2（`interface_version: 2`）。主清单为根目录 `interface.json`，任务与选项按模块拆在 `tasks/*.json` 和 `options/*.json`，由 `import` 字段按顺序加载合并。

## 分片文件索引

- 列表型字段（`task`、`pretask`、`preset`、`global_option`、`setting`）按 `import` 顺序追加。
- 字典型字段（`option`）按键名合并，后导入的同名键会覆盖先导入的定义。

| 文件 | 顶层键 | 内容 |
| --- | --- | --- |
| [options/GameKeys.json](../../../options/GameKeys.json) | `global_option`, `setting`, `option` | 游戏逻辑键位与自动对话分支策略 |
| [options/Runtime.json](../../../options/Runtime.json) | `global_option`, `setting`, `option` | 失焦行为、画面比例、拟人鼠标、DirectML 与断线重连 |
| [tasks/StartGame.json](../../../tasks/StartGame.json) | `pretask`, `option` | 前置预任务 `start_game`（启动游戏并进入主界面） |
| [tasks/Routine.json](../../../tasks/Routine.json) | `option`, `task` | 飞件箱、活动中心、足迹手册、万象收藏、星空街市交游、自动寻路、兑换码 |
| [tasks/Fishing.json](../../../tasks/Fishing.json) | `option`, `task` | 定点/海岸/绕桥钓鱼，以及 `coastal_patrol_test`、`pier_bypass_test`、`inspect_daily_ui` |
| [tasks/Cooking.json](../../../tasks/Cooking.json) | `option`, `task` | 自动做菜 `auto_cook` 与商店批量购买 `shop_bulk_buy` |
| [tasks/TreeChopping.json](../../../tasks/TreeChopping.json) | `option`, `task` | 自动砍树 `tree_chopping` |
| [tasks/AutoRecovery.json](../../../tasks/AutoRecovery.json) | `option`, `task` | 自动复位 `auto_recovery` |
| [tasks/CloseGame.json](../../../tasks/CloseGame.json) | `option`, `task` | 关闭游戏 `close_game` |
| [tasks/Daily.json](../../../tasks/Daily.json) | `option`, `task` | 开发占位任务（`daily_routine`、`crop_market_check`、`galactic_bazaar_daily`） |
| [tasks/Exploration.json](../../../tasks/Exploration.json) | `global_option`, `setting`, `option` | 常驻辅助总开关、子项开关与拾取过滤规则 |
| [tasks/Presets.json](../../../tasks/Presets.json) | `preset` | 新建配置页预设模板 |

完整选项键名、类型与默认值以对应 JSON 文件和 `resource/i18n/` 字典为准。

## `interface.json` 核心字段

- **多语言（`languages` + `$` 键）**：`label`、`description`、`pattern_msg` 以 `$` 开头时，去掉 `$` 后查 `resource/i18n/zh_cn.json` 或 `en_us.json`（`zh_tw` 回退 `zh_cn`，`ja_jp`/`ko_kr` 回退 `en_us`）。可用 `uv run --frozen pytest tests/test_i18n_integrity.py` 校验。
- **控制器（`controller`）**：声明 Windows `petit_windows`（Win32 `FramePool` / `Seize`，开启 HDR 时外挂 `CustomController`）与 Linux `petit_linux_gamescope`、`petit_linux_portal`（PipeWire + Libei/UInput）；`display_short_side` 固定为 `720`。
- **Agent 进程（`agent`）**：`child_exec` 为 `./python/python.exe`，`child_args` 为 `["-u", "-m", "maapetit.agent"]`。非 Windows 下 `maa_agent.rs` 自动回退 `MAAPETIT_PYTHON`、`./python/bin/python3` 或 `.venv/bin/python3`。
- **分组与可见性（`group`）**：包含 `routine`、`game_control`、`periodic`、`experimental`（用户可见）以及 `daily`、`developer`（任务标记 `"developer_only": true`，MCP 强制屏蔽）。
- **遥测（`telemetry`）**：配置正式版 Sentry、失败诊断包与海岸困难帧上传端点；开发构建下自动熔断。

## 内置预设（`tasks/Presets.json`）

新建配置页时提供 5 套预设（`start_game` 按默认规则挂载）：

- `DailyClaims`：日常领奖
- `Fishing`：定点自动钓鱼
- `CoastalFishing`：海岸巡逻自动钓鱼
- `AutoCook`：自动做菜
- `BazaarBridgeFishing`：星空街市绕桥自动钓鱼

## 选项类型与落盘格式

客户端配置保存在 `config/mxu-MaaPetit.json`，预任务记为 `__MXU_PRETASK__start_game`。四种选项类型的 MCP 传参与落盘格式：

| 类型 | MCP 参数值 | `config/mxu-MaaPetit.json` 落盘结构 |
| --- | --- | --- |
| `switch` | `true` / `false` | `{"type": "switch", "value": true}` |
| `select` | `case.name` 字符串 | `{"type": "select", "caseName": "..."}` |
| `checkbox` | `case.name` 字符串数组 | `{"type": "checkbox", "caseNames": ["..."]}` |
| `input` / `hotkey` | `{字段名: 字符串}` | `{"type": "input", "values": {"...": "..."}}` |
