# MCP 工具协议

`python -m maapetit.mcp`（[mcp.py](../../../src/maapetit/mcp.py)）是纯标准库实现的本地 stdio MCP 服务器，供外部 AI 客户端查询与修改首次配置（`ai/mcp_server.py` 为计划在 `v0.4.0` 移除的兼容垫片）。不联网，不能启动任务、操作游戏或读取账号凭据。

## JSON-RPC 2.0 传输

- `stdin` / `stdout` 强制 `UTF-8` 与 `\n` 行分隔，每条消息占单行；`PROTOCOL_VERSION = "2025-06-18"`。
- 支持方法：`initialize`、`ping`、`tools/list`、`tools/call`（未知方法返回 `-32601`）。
- 业务与校验错误通过工具结果 `"isError": true` 返回可读中文提示。

## 权限与写入保护

| 模式 | 命令 | 能力 |
| --- | --- | --- |
| 只读（默认） | `python -m maapetit.mcp` | 暴露 4 个只读工具 |
| 写入 | `python -m maapetit.mcp --allow-write` | 额外暴露 4 个写入工具 |

写入前依次检查：

1. 已传入 `--allow-write`。
2. 主程序未运行（Windows 查 `tasklist` `MaaPetit.exe`，Linux 扫 `/proc`；检测失败按正在运行拒绝）。
3. `config/mxu-MaaPetit.json` 已存在。
4. 参数通过合并后的选项定义与 `verify` 正则校验。
5. 自动备份原配置到 `config/ai-backups/`（最多保留 20 份），再通过临时文件 `os.replace()` 原子写入。

## 工具清单

| 工具 | 模式 | 参数 | 说明 |
| --- | --- | --- | --- |
| `get_setup_status` | 只读 | 无 | 返回版本、`app_running`、`config_exists`、`can_write`、配置页与需人工确认事项 |
| `list_tasks` | 只读 | 无 | 列出用户可见任务与预任务（屏蔽 `developer_only` 与 `HIDDEN_GROUPS`） |
| `get_task_options` | 只读 | `task` | 返回指定任务的选项定义、可选值、默认值与当前值 |
| `read_manual` | 只读 | `slug?`, `query?` | 列出手册目录、按 `slug` 读页或按关键词搜索 |
| `set_task_enabled` | 写入 | `task`, `enabled`, `page?` | 启用或禁用配置页中的任务 |
| `add_task` | 写入 | `task`, `enabled?`, `page?` | 向配置页添加任务 |
| `set_task_option` | 写入 | `option`, `value`, `page?` | 修改任务或全局选项（传参格式见 [Interface 与任务配置](interface-schema.md#选项类型与落盘格式)） |
| `set_game_keys` | 写入 | `keys`, `page?` | 批量更新 `GameKey_*` 全局键位 |
