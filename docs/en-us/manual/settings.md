# Settings, Themes & Updates

Click the gear icon in the top-right corner to configure appearance, keybinds, global hotkeys, LAN web server, updates, and diagnostics.

## Appearance & Themes

![Appearance settings: languages, light/dark mode, and 8 accent themes](../../images/settings-appearance.png)

- **Language**: Simplified Chinese, Traditional Chinese, English, Japanese, and Korean.
- **Themes**: System, Light, or Dark mode with 8 built-in accent colors (default **Quece Blue**), plus custom accent colors and background images.
- **Show Option Previews**: Displays selected option summaries directly under each task in the list.

![Dark mode main window preview](../../images/overview-dark.png)

## Game Keys & Global Hotkeys

- **Game Keys** (**Settings → Task Settings → Game Keys & Dialogue**): Sync these if you rebound default in-game keys (Advance `F`, Phone `ESC`, Map `M`, Backpack `E`, Interact `F`).
- **Global Hotkeys** (**Settings → Hotkeys → Global Hotkeys**): Off by default. When enabled, hotkeys work while the game is focused or MaaPetit is in the tray (Windows also supports middle/side mouse buttons).

| Default | Action | Notes |
| --- | --- | --- |
| `F9` | Toggle Resident Assist | Requires at least one helper enabled |
| `F10` | Start current queue | Requires at least one task enabled |
| `F11` | Stop running task | Active during task execution only |

**Troubleshooting**: Avoid `F5` and `F12`, and check for conflicts with other apps or another tray instance of MaaPetit. On Linux Wayland, global hotkeys may not fire; use window buttons or the tray menu instead.

## General & LAN Web Server

- **Startup & Tray** (**Settings → General**): Minimize to tray on close, launch at login, auto-run on startup, delete confirmations, and layout reset.
- **Disconnect on Idle** (Windows only, on by default): Detaches capture after tasks finish to avoid FPS drops on cursor overlays, and reconnects on the next run (does not affect Resident Assist).
- **LAN Web Server** (**Settings → Web Server**): Off by default; listens on `12701` when enabled (**restart required** after port/toggle changes). Enable **Allow LAN Access** to bind `0.0.0.0` for phones/tablets on the same network; pick the NIC matching your phone's subnet if multiple addresses appear.

| Default Wi-Fi | Manual Ethernet |
| --- | --- |
| ![Web server address list in light mode](../../images/web-server-light.png) | ![Selected Ethernet address in dark mode](../../images/web-server-dark.png) |

> [!CAUTION]
> The web server has no login password. Never enable LAN access on public Wi-Fi or forward the port to the internet.

## Installer, Updates & Mirrors

- **Installer & Uninstall (Windows)**: Installs to `%LOCALAPPDATA%\Programs\MaaPetit` by default; upgrades and uninstalls preserve `config/`, `cache/`, `logs/`, and `debug/`.
- **Auto Update**: Checks every 30 minutes by default (configurable to 15/30/60/360 minutes or off under **Settings → Updates**), preferring `.patch.zip` delta packages and applying while idle. Supports **Stable / Beta** channels.
- **Channels**: Supports **MirrorChyan** CDK or free **GitHub** releases (stored in the OS credential vault). If GitHub hits the anonymous `60/hr` rate limit, add a no-scope Personal Access Token (`5000/hr`) or custom proxy prefixes (e.g. `https://gh-proxy.org`); all downloads verify official SHA-256 checksums.

## Logs & Anonymous Diagnostics

- **Export Logs** (**Settings → Debug → Export Logs**): Bundles recent logs and failure frames (up to `24.5 MB`) into a `.zip` for bug reports.
- **Anonymous Telemetry** (**Settings → General → Help Improve MaaPetit**): Separate toggles for crash reports, route telemetry, coastal hard-frame sampling (max 5/day per device with bottom-right UID masked), and gameplay stats; free-text fields only record filled/empty state.
