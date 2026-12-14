# 本地构建与打包

## 环境准备

- Windows 10 / 11 x64
- Git
- [uv](https://docs.astral.sh/uv/)（自动准备 Python 3.12）
- Node.js 24.13.0
- pnpm 10.28.0（`corepack enable pnpm` 即可）
- Rust 1.99.0（`rustup` 会按 `rust-toolchain.toml` 自动切换）
- Visual Studio 2022 Build Tools，勾选「使用 C++ 的桌面开发」
- PowerShell 7

> [!NOTE]
> 版本号以 `.node-version`、`rust-toolchain.toml`、`.python-version`、`client/package.json` 为准。

## 检查本地环境

```powershell
git --version
uv --version
node --version
pnpm --version
rustc --version
```

## 拉取与启动

```powershell
git clone https://github.com/architect9331/MaaPetit.git
cd MaaPetit
uv sync
cd client
pnpm install --frozen-lockfile
pnpm run dev:app
```

> [!TIP]
> 游戏以管理员权限运行时，终端也要用管理员打开。

改 Python 代码后重跑任务即可生效，前端热更新，Rust 自动重编。

## 提交前检查

```powershell
uv run --no-project python scripts/release.py check
uv run --frozen ty check
uv run --frozen pytest
pnpm --dir client test
cargo test --manifest-path client/src-tauri/Cargo.toml --lib --locked
```

## 打包

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1 -Action Package
```

产物在 `artifacts/`：便携 zip、安装包（装了 NSIS 3 才有）、源码包、`SHA256SUMS.txt`。

只跑某一步：

| `-Action` | 做什么 |
| --- | --- |
| `Check` | 只校验清单、版本号、锁文件 |
| `Runtime` | 只准备 Python 运行环境并自检 |
| `Build` | 只编译桌面端，产物 `client/src-tauri/target/release/mxu.exe` |

## 改依赖要同步的文件

- Python 依赖：改 `pyproject.toml` 后 `uv lock`
- 嵌入式 Python 版本：`.python-version` + `build/runtime.lock.json`
- OCR 模型：`build/resource-models.lock.json` + `THIRD_PARTY_NOTICES.md`
- 客户端版本号三处保持一致：`client/package.json`、`client/src-tauri/Cargo.toml`、`client/src-tauri/tauri.conf.json`

## Linux（实验性）

```bash
# Fedora
sudo dnf install webkit2gtk4.1-devel gtk3-devel libappindicator-gtk3-devel \
  librsvg2-devel openssl-devel libsoup3-devel pkgconf-pkg-config gcc gcc-c++ make perl

# Debian / Ubuntu
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libssl-dev libsoup-3.0-dev build-essential pkg-config

# Arch
sudo pacman -S webkit2gtk-4.1 libappindicator-gtk3 librsvg openssl libsoup3 base-devel
```

装完后启动命令与 Windows 相同。常见问题：

```bash
# 窗口空白（Wayland + WebKitGTK）
WEBKIT_DISABLE_DMABUF_RENDERER=1 pnpm run dev:app

# 系统 OpenSSL 4.x 下 openssl-sys 编译失败
cargo update -p openssl --precise 0.10.82

# 直接 cargo build 的二进制会去连 localhost:1420，独立运行用这个
pnpm run build:app
```

- GNOME 看不到托盘图标：装 AppIndicator 扩展。
- 「启动游戏」「关闭游戏」和调试悬浮窗只在 Windows 上有。
- Wayland 下全局快捷键可能没反应。

发版流程见 [测试、CI 与发布](testing-and-ci.md)。
