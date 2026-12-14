# 测试、CI 与发布

## 本地测试

```powershell
# 清单、版本号、锁文件、JSON/Python 语法与 OCR 哈希
uv run --no-project python scripts/release.py check

# Python 类型检查与单测
uv run --frozen ty check
uv run --frozen pytest

# 文档与 MCP 测试
uv run --frozen pytest tests/test_docs_and_mcp.py -v

# 前端测试与构建
pnpm --dir client install --frozen-lockfile
pnpm --dir client test
pnpm --dir client run build

# Rust 检查与单测
cargo check --manifest-path client/src-tauri/Cargo.toml --locked
cargo test --manifest-path client/src-tauri/Cargo.toml --lib --locked
```

## CI 工作流

`.github/workflows/` 下共有 9 个工作流：

| 文件 | 触发 | 职责 |
| --- | --- | --- |
| `ci.yml` | `main` 的 `push` / `pull_request` | `preflight` + 按路径过滤运行 Python / 前端 / Rust 检查 |
| `pr-frontend-screenshot.yml` | `main` 的 `pull_request` | 改动 `client/src/` 时检查 PR 是否附带截图 |
| `antispam-guard.yml` | Issue / PR 评论创建或编辑 | 恶意评论检测与清理 |
| `tracking-issue-sync.yml` | Issue 变更、`main` push、手动 | 同步追踪帖的 `Part of #N` 与子任务状态 |
| `build-windows.yml` | `main` 或 `release/*` 手动 | 定稿版本与 `CHANGELOG.md`、打包 Windows、发布 Release 并触发 Linux 与镜像 |
| `build-linux.yml` | `workflow_call` / 手动 | 构建便携 `.tar.gz` 并附加到对应 Release |
| `sync-update-mirrors.yml` | `workflow_call` / 手动 | 同步更新包到 SourceForge 镜像 |
| `mirrorchyan_release.yml` | 手动（由 `publish` 派发） | 上传 Windows 包到 Mirror酱 |
| `mirrorchyan_release_note.yml` | `release: edited` / 手动 | 同步 Release 更新说明到 Mirror酱 |

## 发版与镜像

日常合并只合源码不发版；用户可见改动放在 `changelog.d/` 碎片文件。发版时在 `main` 或 `release/*` 分支触发 `build-windows.yml`：

```powershell
# 自动按补丁号递增
gh workflow run build-windows.yml --ref main

# 指定版本号或在独立发布分支发版
gh workflow run build-windows.yml --ref release/0.2.5 -f version=0.2.5
```

- `scripts/publish_release.py` 会汇总 `changelog.d/` 到 `CHANGELOG.md`，递增 `interface.json`（若 `client/` 有改动则同步递增三处客户端版本号），校验附件哈希后再公开 Release。
- `build-windows.yml` 发布成功后自动调用 `build-linux.yml` 追加 `.tar.gz`，并派发 Mirror酱与 SourceForge 同步（SourceForge 需配置 `build/update-mirrors.json` 的 `sourceforge_project` 及仓库 Secrets：`SOURCEFORGE_USERNAME`、`SOURCEFORGE_SSH_KEY`、`SOURCEFORGE_KNOWN_HOSTS`）。

## 增量补丁与更新线路

- `scripts/incremental.py` 为最近 10 个版本生成直达增量包（`*.patch.zip`）和逐文件清单（`*-update.json`）；`config`、`cache`、`logs`、`debug` 等用户目录禁止进入补丁路径。
- 更新线路定义在 `build/update-mirrors.json`，客户端并发测速（GitHub + 代理节点，超时 6s），失败时自动换线并以 SourceForge 保底。
