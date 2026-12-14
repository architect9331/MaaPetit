# Quick Start & Install

## Requirements

- Windows 10 / 11 x64 (for Linux, see [Connection](connection.md#linux-gnome-wayland-connection--verification)).
- *Petit Planet* PC client in **16:9 Windowed** or **16:10 Fullscreen**.
- Disable third-party GPU filters (e.g. NVIDIA Game Filter) and screen overlays; Windows HDR can stay enabled.
- If the game runs as Administrator, run `MaaPetit.exe` as Administrator too.

## Download & Install

1. Download `MaaPetit-v*-win-x86_64.zip` (portable) or `*-setup.exe` (installer) from [GitHub Releases](https://github.com/architect9331/MaaPetit/releases) or [MirrorChyan](https://mirrorchyan.com/zh/projects?rid=MaaPetit&source=maapetit_readme).
2. Extract the portable zip completely to a normal folder (e.g. `D:\Tools\MaaPetit`); avoid running from inside the zip or `C:\Program Files`.
3. If prompted for missing runtime libraries, install [Visual C++ Redistributable (x64)](https://aka.ms/vc14/vc_redist.x64.exe) and reboot.

## First Launch

1. Launch `MaaPetit.exe` and accept the first-run notice.
2. Start the game and enter playable gameplay (keep the window un-minimized).
3. Under **Settings → Task Settings → Runtime → Game Display Profile**, match `16:9 Windowed` or `16:10 Fullscreen`; sync custom keybinds under **Game Keys & Dialogue**.
4. Pick a preset tab, check tasks, and click **Start** (or press `F10`).

![First-run notice dialog](../../images/first-run-notice.png)

> [!NOTE]
> MaaPetit uses screen capture and input simulation only without modifying game files or memory; evaluate third-party automation risks before use.
