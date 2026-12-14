# Connection, Display & HDR

## Window Binding & Privileges

MaaPetit binds automatically to windows titled `星布谷地` or `Petit Planet`:

- **Do not minimize the game**: Minimized windows stop rendering and produce black/frozen frames.
- **Match elevation**: If the game runs as Administrator, run `MaaPetit.exe` as Administrator too so simulated input is not blocked.

## Display Profile (16:9 & 16:10)

Set **Settings → Task Settings → Runtime → Game Display Profile**:

- **`16:9 Windowed` (default)**: `1920×1080`, `1600×900`, `1280×720`, etc.
- **`16:10 Fullscreen`**: `2560×1600`, `1920×1200`, or letterboxed fullscreen.

## Windows HDR Support

When Windows HDR is enabled, MaaPetit captures via WGC FP16 and tone-maps on the GPU without altering your display output. Configure under **Settings → General → HDR Compatibility (Windows)**:

- **Capture Mode**: `Auto` (default), `Force HDR` (for multi-monitor quirks), or `Off (SDR)`.
- **Brightness Compensation**: `50%–150%` (default `100%`), applies live without reconnecting (toggling `Off` requires reconnecting).

## Focus-Lost Policy & Mouse Style

- **On Focus Lost** (**Settings → Task Settings → Runtime**):
  - `Auto Pause` (default): Pauses tasks and freezes timeouts until you return to the game.
  - `Refocus Game`: Periodically brings the game back to the foreground.
  - `Background (borrow mouse)`: UI-only claim tasks only; 3D navigation, Bazaar daily, and fishing are skipped.
- **Mouse/Camera Motion**: `Instant` by default; `Brisk`, `Natural`, or `Relaxed` add human-like easing.

## Linux (GNOME Wayland) Connection & Verification

- **Desktop Portal (`petit_linux_portal`)**: Uses PipeWire ScreenCast + `/dev/uinput`. Requires `/dev/uinput` read/write permission, fullscreen game, accurate screen dimensions, and sharing the **entire monitor** in the ScreenCast prompt (auto-pause on focus loss is unavailable on Wayland).
- **Gamescope (`petit_linux_gamescope`)**: Uses PipeWire + `libei` without `/dev/uinput`. Wrap Flatpak launchers with host `gamescope`:

```bash
gamescope -W 1280 -H 720 -w 1280 -h 720 --expose-wayland -- flatpak run moe.launcher.anime-games-launcher
```

- **Status**: `GNOME Wayland + petit_linux_portal (16:10)` is verified in-game for daily claims, coastal fishing, and Resident Assist; `petit_linux_gamescope` is API-verified; KDE/X11/SteamOS are untested; `start_game`/`close_game` are Windows-only.
