# FAQ & Troubleshooting

## "Framework load failed" or outdated runtime

- Install the latest [Visual C++ Redistributable (x64)](https://aka.ms/vc14/vc_redist.x64.exe) and **reboot**.
- Extract the full zip to a normal folder (not inside the zip or `C:\Program Files`) and whitelist it in your antivirus.

## Stuck on "Starting..." when clicking Start

- Verify the bundled Python from the install folder:

```powershell
.\python\python.exe -c "import sys;print(sys.version)"
```

- If it prints nothing or misses a DLL, re-extract the full archive and whitelist the folder.

## Immediate crash on clicking Start

Ensure the folder is not in a protected path or blocked by antivirus; if crashes persist, temporarily enable **Settings → Debug → IPC Compatibility Mode**.

## "Window not found" or black capture

- Make sure the game is **not minimized**; run `MaaPetit.exe` as Administrator if the game runs elevated.
- On multi-GPU/multi-monitor setups, move the game to the primary display or toggle windowed/fullscreen once.

## Washed-out or clipped colors with Windows HDR

- Under **Settings → General → HDR Compatibility (Windows)**, try **Force HDR** and adjust **Brightness Compensation** (`50%–150%`) live.
- Disable GPU filters and Windows Auto HDR; if still off, set capture mode to **Off (SDR)**, disable Windows HDR, and reconnect.

## Recognition works, but clicks/keys do nothing

- **Elevation mismatch**: Run `MaaPetit.exe` as Administrator.
- **Keybind mismatch**: Sync Phone/Map/Backpack/Interact keys under **Settings → Task Settings → Game Keys & Dialogue**.
- **Background mode**: 3D navigation and fishing do not support **Background (borrow mouse)**; switch back to **Auto Pause** or **Refocus Game**.

## Coastal patrol skips shadows, miscasts, or stops

- Check **Game Display Profile** (`16:9 Windowed` / `16:10 Fullscreen`), zoom out fully, and disable GPU filters.
- Use **Spot Fishing** for freshwater and **Bazaar Bridge Fishing** for the canal bridge.
- Check if **Target Quality** is set to **Gold-Rim Only** (which skips normal shadows).

## Not eating at 0 hunger

Ensure food is placed in the `Z` quick slot and no map or dialog is open on screen.

## Antivirus false positives

Unsigned open-source binaries using window capture and input simulation may trigger heuristic alerts. Download only from [GitHub Releases](https://github.com/architect9331/MaaPetit/releases) or [MirrorChyan](https://mirrorchyan.com/zh/projects?rid=MaaPetit&source=maapetit_readme) and whitelist the folder.

## Linux (GNOME Wayland) Issues

- **Offset clicks or `1152×720` mismatch**: Select `16:10 Fullscreen` for 16:10 displays, share the **entire monitor** in ScreenCast, and enter exact pixel dimensions.
- **`petit_linux_portal` permission denied**: Grant read/write access to `/dev/uinput`, or switch to `gamescope`.
- **No `gamescope` instances found**: Wrap Flatpak launchers with host `gamescope` (see [Connection](connection.md#linux-gnome-wayland-connection--verification)) and check:

```bash
ls -la /run/user/$(id -u)/gamescope*
pw-cli list-objects Node | grep -i gamescope
```

- **Python dependency errors**: Run `uv sync` at the repo root (see [Build & Packaging](../develop/build.md#linux-experimental)). `start_game` and `close_game` are hidden on Linux.

## Reporting Bugs

1. Click **Settings → Debug → Export Logs** (`<= 24.5 MB`, UID automatically masked).
2. Post to [GitHub Issues](https://github.com/architect9331/MaaPetit/issues) or QQ groups (`1131051992` / `1139251633` / `1129074063`) with your resolution/aspect, HDR state, and location.
