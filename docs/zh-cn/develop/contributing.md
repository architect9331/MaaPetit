# 参与贡献与 PR 指南

## 开工前

1. 看对应 Issue 和当前 Open PR，确认没人撞车，留言认领或先开 Draft PR。
2. Fork `architect9331/MaaPetit`，从最新 `main` 切分支（如 `feat/...`、`fix/...`、`docs/...`）。
3. 一个 PR 只做一件事；无关清理拆开提。

## 提交前检查

```powershell
uv run --no-project python scripts/release.py check
uv run --frozen ty check
uv run --frozen pytest
```

- 改了 `client/src/`：跑 `pnpm --dir client test` 和 `pnpm --dir client run build`，并在 PR 正文附**打包构建后的界面截图**（纯单测或纯逻辑可写 `no-ui-change: <原因>`）。
- 改了 `client/src-tauri/`：跑 `cargo check --manifest-path client/src-tauri/Cargo.toml --locked` 和 `cargo test --manifest-path client/src-tauri/Cargo.toml --lib --locked`。
- 涉及识别、寻路、做菜、常驻辅助或 HDR：在游戏内实机跑过再提，并在 PR 注明分辨率/比例（16:9 或 16:10）、HDR 开关状态及未覆盖范围。

## 硬约束

- **配置兼容**：不要重命名 `tasks/*.json`、`options/*.json` 中已发布的 `name` 键名。
- **版本号**：日常 PR 不要改 `interface.json` 或三端客户端版本号，发版工作流会自动处理。
- **锁文件**：改 `pyproject.toml` 后跑 `uv lock`（不加 `onnxruntime`、`torch` 等重型推理包）；改 OCR 模型同步 `build/resource-models.lock.json` 和 `THIRD_PARTY_NOTICES.md`。
- **双语与文档**：改 `$` 文案同步 `resource/i18n/zh_cn.json` 与 `en_us.json`；改 `docs/` 保持中英 1:1 镜像并跑 `uv run --frozen pytest tests/test_docs_and_mcp.py -v`。
- **更新日志**：用户可见改动在 `changelog.d/<slug>.<feat|opt|fix|refactor|docs>.md` 新增单级 `- ` 列表，不要直接改 `CHANGELOG.md`。
- **隐私与卫生**：游戏截图必须遮黑右下角玩家 UID；不要提交 `.build/`、`artifacts/`、`config/`、`logs/`、`debug/`、密钥、本机路径或个人 AI 配置（`AGENTS.override.md`、`CLAUDE*.md`、`.cursor/` 等）。

## 开源许可与交流

- 本项目源码采用 `AGPL-3.0-only`（见 `LICENSE`），第三方组件许可置于 `licenses/` 与 `THIRD_PARTY_NOTICES.md`。
- 讨论与认领可开 GitHub Issue，或加开发 QQ 群：`1136899996`。
