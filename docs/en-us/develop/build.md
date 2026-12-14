# Build & Packaging

## Prerequisites

- Windows 10 / 11 x64
- Git
- [uv](https://docs.astral.sh/uv/) (manages Python 3.12 automatically)
- Node.js 24.13.0
- pnpm 10.28.0 (`corepack enable pnpm`)
- Rust 1.99.0 (`rustup` switches via `rust-toolchain.toml`)
- Visual Studio 2022 Build Tools with "Desktop development with C++"
- PowerShell 7

> [!NOTE]
> Authoritative pins live in `.node-version`, `rust-toolchain.toml`, `.python-version`, and `client/package.json`.

## Verify Environment

```powershell
git --version
uv --version
node --version
pnpm --version
rustc --version
```

## Clone & Run

```powershell
git clone https://github.com/architect9331/MaaPetit.git
cd MaaPetit
uv sync
cd client
pnpm install --frozen-lockfile
pnpm run dev:app
```

> [!TIP]
> If the game runs as Administrator, open your terminal as Administrator as well.

Python edits take effect on the next task run; frontend uses Vite HMR; Rust recompiles automatically.

## Pre-commit Checks

```powershell
uv run --no-project python scripts/release.py check
uv run --frozen ty check
uv run --frozen pytest
pnpm --dir client test
cargo test --manifest-path client/src-tauri/Cargo.toml --lib --locked
```

## Packaging

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1 -Action Package
```

Outputs go to `artifacts/`: portable zip, NSIS installer (when NSIS 3 is available), source archive, and `SHA256SUMS.txt`.

Single-step actions:

| `-Action` | Purpose |
| --- | --- |
| `Check` | Validate manifests, versions, and lockfiles only |
| `Runtime` | Prepare and verify the Python runtime only |
| `Build` | Build client binary only (`client/src-tauri/target/release/mxu.exe`) |

## Lockfiles & Sync

- Python deps: edit `pyproject.toml` then run `uv lock`
- Embedded Python: `.python-version` + `build/runtime.lock.json`
- OCR models: `build/resource-models.lock.json` + `THIRD_PARTY_NOTICES.md`
- Keep client version identical in `client/package.json`, `client/src-tauri/Cargo.toml`, and `client/src-tauri/tauri.conf.json`

## Linux (Experimental)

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

Startup commands match Windows. Common fixes:

```bash
# Blank window on Wayland + WebKitGTK
WEBKIT_DISABLE_DMABUF_RENDERER=1 pnpm run dev:app

# openssl-sys build failure on OpenSSL 4.x
cargo update -p openssl --precise 0.10.82

# Plain cargo build points at localhost:1420; use this for standalone runs
pnpm run build:app
```

- Missing tray icon on GNOME: install the AppIndicator extension.
- `start_game`, `close_game`, and debug overlay are Windows-only.
- Global hotkeys may not fire on Wayland.

See [Testing, CI & Release](testing-and-ci.md) for the release pipeline.
