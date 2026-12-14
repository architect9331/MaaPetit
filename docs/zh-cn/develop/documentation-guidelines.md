# 文档编写规范

`docs/` 同时用于 GitHub 浏览、便携包离线文档、MCP `read_manual` 和官网静态站。

## 目录与镜像

- `docs/zh-cn/` 与 `docs/en-us/` 保持严格 1:1 文件镜像，同一次提交同步增删。
- `manual/` 面向玩家（是什么、怎么开、常见坑）；`protocol/` 面向配置与集成；`develop/` 面向贡献者。
- `docs/manual.md` 与 `docs/manual.en.md` 作为旧锚点跳转索引保留，不要删除。

## `docs/nav.json` 维护

- `file` 写相对路径（如 `develop/custom-agent.md`），目录首页 `README.md` 对应的 `slug` 省略 `/README`。
- 每篇一级 `# ` 标题与 `nav.json` 的 `title` 保持一致；不要手写「返回首页」或目录列表。
- `legacyManualAnchors` 中的旧兼容键不要随意删改。

## 格式红线

- **禁用原始 HTML**：`docs/zh-cn/` 与 `docs/en-us/` 禁止任何 HTML 标签；尖括号占位符用反引号包起来（如 `<socket_id>`）。
- **提示框**：使用 GFM 原生语法（`[!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]`），不要连续或嵌套。
- **站内链接**：使用相对 `.md` 路径。
- **标点与风格**：正文禁用破折号；标题和列表禁止 emoji；中文 UI 元素用「」，代码/键名/命令用反引号 `` ` ``；不手抄会在源码里变动的总数，改用链接指向源文件。

## 截图（`docs/images/`）

- 统一小写连字符 `.png`，中英文共用；同一页达 5 张以上放 `docs/images/<功能名>/`（含文字标注的示意图按语种分 `*.png` 和 `*-en.png`）。
- 游戏截图必须遮黑右下角玩家 UID。

## 提交前校验

```powershell
uv run --frozen pytest tests/test_docs_and_mcp.py -v
```
