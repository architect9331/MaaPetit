# Architecture

MaaPetit runs across four layers: React frontend, Tauri 2 Rust host, MaaFramework core, and a Python 3.12 Agent subprocess.

## Layer Topology

```text
React 19 + Zustand (client/src/)
   ├── Tauri IPC (Desktop) ──┐
   └── HTTP + /ws (LAN) ─────┼─> Tauri 2 Rust Workspace (client/src-tauri/)
                             │     ├── src/ (mxu shell / tray / webview2)
                             │     ├── crates/maapetit-core/ (commands / hdr / mouse_guard / Axum :12701)
                             │     └── crates/maapetit-daemon/ (background daemon)
                             v FFI
                     MaaFramework 5.14.2 (Capture / OCR / AgentClient)
                             │ Agent IPC
                             v
                     Python 3.12 Agent (src/maapetit/agent/)
                       ├── registration.py / task_control.py / mouse_guard.py
                       ├── action/* / recognition/*
                       └── navigation/* / ort_ctypes.py -> maafw/onnxruntime_maa.dll
```

Standalone MCP server `python -m maapetit.mcp` ([mcp.py](../../../src/maapetit/mcp.py)) talks over stdio to external AI tools (read-only by default; `--allow-write` requires closing the desktop app).

## Frontend (`client/src/`)

- **Shared Desktop & Web UI**: Uses `@tauri-apps/api` IPC inside Tauri and switches to Axum REST + `/ws` in a LAN browser using the same components and Zustand stores.
- **Offline Workbenches**: Crop/compost (`utils/cropPlantingData.ts`), flower hybridizing (`utils/flowerHybrid.ts`), cooking recipes (`utils/cuisineRecipes.ts`), and creature/neighbor/starsea modals (`components/*WorkbenchModal.tsx`) run locally in the browser.
- **Themes & Layout**: `themes/` provides 8 accent themes (default `quece`); `hooks/useIsMobile.ts` switches to mobile drawer navigation below `768px`.

## Rust Workspace (`client/src-tauri/`)

- **`src/` (`mxu` -> `MaaPetit.exe`)**: Window shell, system tray (`tray.rs`), debug/fishing overlays, and WebView2 bootstrap (`webview2/`). `Cargo.toml` disables `tauri-plugin-http` default `cookies` to avoid `%LOCALAPPDATA%` permission errors.
- **`crates/maapetit-core/`**:
  - `commands/`: MaaFramework lifecycle, delta updates & mirror racing, fishing/harvest stats, diagnostic uploads, and anonymous Sentry telemetry.
  - `hdr/`: Windows HDR capture via WGC FP16 + D3D11 Compute Shader (loads `d3dcompiler_47.dll` at runtime, zero extra crates), writing tone-mapped `BGR8` frames to `MaaCustomController`.
  - `mouse_guard.rs`: Background `WH_MOUSE_LL` hook communicating with Python over named shared memory (`MPMG`).
  - `web_server.rs`: Axum server (default port `12701`, binds `0.0.0.0` when LAN access is enabled) serving `/interface`, `/config`, `/maa/*`, and `/ws`.
- **`crates/maapetit-daemon/`**: Standalone background daemon crate.

## Python Agent (`src/maapetit/agent/`)

- **Registration & Foreground Guard**: `registration.py` wraps `@agent_action` / `@agent_recognition` with profiling, `ForegroundSession` pause/resume (`task_control.py`), and 16:9 / 16:10 aspect validation (`game_view.py`).
- **Mouse Guard**: `mouse_guard.py` acquires short leases over shared memory, yields to active user input, and replays accumulated physical cursor deltas after clicking.
- **Zero-Wheel ONNX Inference**: `ort_ctypes.py` calls `maafw/onnxruntime_maa.dll` via `ctypes` (supports CPU with `DirectML` fallback, and `cv2.dnn` fallback off-Windows), avoiding `onnxruntime` wheels.
- **Navigation & Vision**: `navigation/` (5 modules) handles beacon tracking, M-map coastline return, and S-curve smooth turns; `fishing_vision.py`, `fish_rarity.py`, and `food_vision.py` handle bite/radiant recognition and safe eating; `network_recovery.py` and `daily_quota.py` handle typed reconnect states and quota tracking.

## Telemetry & Privacy Boundaries

1. **Dev Build Cutoff**: `isTelemetryBlockedByBuild()` in `telemetryService.ts` disables telemetry on dev and non-release builds.
2. **No Default PII**: Rust Sentry sets `send_default_pii(false)` and uses a one-way hashed `MACHINE_ID`.
3. **Independent Toggles**: Error reporting, route telemetry, coastal hard-frame sampling, and gameplay stats each have separate toggles.
4. **Redaction & UID Masking**: Free-text inputs collapse to `'filled'` / `'empty'`; diagnostic images always mask the bottom-right player UID via `diagnostics.diagnostic_image(frame, full_frame=True)` before encoding.
