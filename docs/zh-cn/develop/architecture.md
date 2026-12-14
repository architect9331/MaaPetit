# 系统架构

MaaPetit 由四层组成：React 前端、Tauri 2 Rust 宿主、MaaFramework 调度核心与 Python 3.12 Agent 子进程。

## 分层拓扑

```text
React 19 + Zustand (client/src/)
   ├── Tauri IPC (桌面端) ──┐
   └── HTTP + /ws (局域网) ─┼─> Tauri 2 Rust Workspace (client/src-tauri/)
                            │     ├── src/ (mxu 壳 / tray / webview2)
                            │     ├── crates/maapetit-core/ (命令 / hdr / mouse_guard / Axum :12701)
                            │     └── crates/maapetit-daemon/ (后台守护)
                            v FFI
                    MaaFramework 5.14.2 (截图 / OCR / AgentClient)
                            │ Agent IPC
                            v
                    Python 3.12 Agent (src/maapetit/agent/)
                      ├── registration.py / task_control.py / mouse_guard.py
                      ├── action/* / recognition/*
                      └── navigation/* / ort_ctypes.py -> maafw/onnxruntime_maa.dll
```

独立 MCP 服务 `python -m maapetit.mcp`（[mcp.py](../../../src/maapetit/mcp.py)）走 stdio 与外部 AI 工具通信，默认只读，写入需 `--allow-write` 且关闭桌面端。

## 前端（`client/src/`）

- **双通道同源**：桌面端走 `@tauri-apps/api` IPC，浏览器访问局域网服务时切到 Axum REST + `/ws` WebSocket，共用同一套组件和 Zustand store。
- **离线规划工作台**：农作物（`utils/cropPlantingData.ts`）、花朵杂交（`utils/flowerHybrid.ts`）、料理食谱（`utils/cuisineRecipes.ts`）以及生物/邻居/星海弹窗（`components/*WorkbenchModal.tsx`）全部在前端本地解算。
- **主题与响应式**：`themes/` 提供 8 套强调色（默认 `quece`），`hooks/useIsMobile.ts` 在宽度 `< 768px` 时切窄屏抽屉布局。

## Rust Workspace（`client/src-tauri/`）

- **`src/`（`mxu` -> `MaaPetit.exe`）**：桌面窗口、系统托盘（`tray.rs`）、调试/钓鱼悬浮窗、WebView2 引导（`webview2/`）。`Cargo.toml` 显式关闭 `tauri-plugin-http` 默认 `cookies` 特性，避免 `%LOCALAPPDATA%` 权限异常。
- **`crates/maapetit-core/`**：
  - `commands/`：MaaFramework 生命周期、增量更新与多线路测速、钓鱼/收获统计、诊断上传、匿名遥测（Sentry）。
  - `hdr/`：Windows HDR 下通过 WGC FP16 + D3D11 Compute Shader（运行时动态加载 `d3dcompiler_47.dll`，零额外 crate）完成色调映射后直写 `MaaCustomController`。
  - `mouse_guard.rs`：独立线程维护 `WH_MOUSE_LL` 钩子，经命名共享内存（`MPMG`）协同保护点击。
  - `web_server.rs`：Axum 服务（默认端口 `12701`，开启局域网访问时绑定 `0.0.0.0`，提供 `/interface`、`/config`、`/maa/*` 与 `/ws` 实时流）。
- **`crates/maapetit-daemon/`**：独立后台守护进程。

## Python Agent（`src/maapetit/agent/`）

- **注册与防失焦**：`registration.py` 统一包装 `@agent_action` / `@agent_recognition`，接入耗时统计、前后台会话（`task_control.py` 的 `ForegroundSession` 在切出游戏时挂起并顺延超时）与比例校验（`game_view.py` 兼容 16:9 / 16:10）。
- **低级鼠标守护**：`mouse_guard.py` 通过共享内存向 Rust 钩子申请短时租约，点击前礼让手部移动，点击后回放累加位移。
- **零额外依赖 ONNX 推理**：`ort_ctypes.py` 直接调用 `maafw/onnxruntime_maa.dll`（支持 CPU 与 `DirectML` 回退，非 Windows 或缺失 DLL 时回退 OpenCV `cv2.dnn`），不打入 `onnxruntime` wheel。
- **寻路与视觉**：`navigation/`（5 个模块）负责信标追踪、M 图定位返海与 S-curve 平滑转镜；`fishing_vision.py` / `fish_rarity.py` / `food_vision.py` 负责鱼影、焕彩结算识别与防遮挡进食；`network_recovery.py` 与 `daily_quota.py` 处理断线重连状态机与每日配额。

## 遥测与隐私边界

1. **开发构建熔断**：`telemetryService.ts` 的 `isTelemetryBlockedByBuild()` 在开发模式或非正式构建下直接禁用遥测。
2. **无默认 PII**：Rust Sentry 固定 `send_default_pii(false)`，仅使用硬件单向哈希生成的匿名 `MACHINE_ID`。
3. **独立开关**：错误上报、路线遥测、海岸困难帧采样、玩法统计各自独立开关。
4. **文本脱敏与 UID 遮黑**：自由文本输入统一折叠为 `'filled'` / `'empty'`；诊断截图与采图编码前强制调用 `diagnostics.diagnostic_image(frame, full_frame=True)` 遮黑右下角玩家 UID。
