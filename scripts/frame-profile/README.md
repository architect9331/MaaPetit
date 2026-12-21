# WebView2 帧分析

Windows x64 下用 Rust 录制 MaaPetit 开发窗口。输出原生 Perfetto trace，沿用 Shapez Profiler 的 PerfSample 和调用栈表。各进程、线程和帧之间使用 QPC 时间轴。不依赖 Python，也不需要启动另一套前端。

## 录制

依赖 Rust、PowerShell 7、Windows Performance Toolkit 的 xperf、PresentMon 2.5.1 Console、LLVM 的 llvm-readobj、llvm-pdbutil 和 llvm-symbolizer，以及 Perfetto v59.1 trace_processor_shell。使用能运行 Windows sudo 的终端。xperf 需要内核录制权限。先结束自己正在跑的其他内核采集，工具在无法创建会话时会报错。

在仓库根目录开一个终端，只对开发进程启用本机 WebView2 调试。调试端口允许本机调用页面能力，测完退出开发进程。

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=19347'
pnpm --dir client dev:app
```

打开要测的页面，保持窗口在前台、非最大化，关闭浮窗和 DevTools。采集器默认选本会话中唯一的 mxu 主窗口、其 WebView2 子进程里工作集最大的 renderer，以及本会话工作集最大的 DWM。Dev 与 Release 同时运行时用 `$env:PROFILE_PID = '12345'` 指定实际宿主进程号。调试端口要对应同一个实例，采集器不会自动关联端口与 PID。多 WebView 时检查 run.json 的进程号和页面。热更新后先完整重载并确认测试界面。

比较录制前先核对 `run.json`。分开看 `target.app_path`（宿主程序路径）和 `frontend`（同源模块入口路径、是否加载 Vite 客户端）。例如 `target/debug/mxu.exe` 也能加载 `/assets/` 下的打包前端。路径只能提示构建目录，具体优化等级还要看当时的 Cargo 配置和构建参数。无调试端口的 cadence 和 native 不探测前端。旧录制缺少这些字段时仍可导出。

第二个终端执行下面的命令。调整工具路径。每次录制使用新目录。

```powershell
Set-Location scripts/frame-profile
$env:PRESENTMON = 'C:\Program Files\Intel\PresentMon\PresentMonConsoleApplication\PresentMon-2.5.1-x64.exe'
$env:TRACE_PROCESSOR = (Get-ChildItem "$HOME/.local/share/perfetto/prebuilts/trace_processor_shell-*.exe" | Select-Object -First 1).FullName
New-Item -ItemType Directory -Force results | Out-Null
cargo run --locked -- results/first step
cargo run --locked -- results/first symbols results/symbols
$env:PROFILE_SYMBOLS = (Resolve-Path results/symbols).Path
cargo run --locked -- results/first export "$env:PROFILE_SYMBOLS/msedge.dll.pdb"
cargo run --locked -- results/drag resize
cargo run --locked -- results/nav sidebar
```

首次 symbols 按本机 PE 的 CodeView 标识从微软公共符号服务器下载 PDB，Edge 文件可达数百 MB。导出时核对 GUID。运行时升级后换新缓存目录。如果已经有同版 PDB，直接设 PROFILE_SYMBOLS 指向缓存，录制会自动导出。缺失的系统符号保留模块和地址。导出历史录制需要保留对应版本的运行时二进制与符号。

| 场景 | 操作 |
|---|---|
| step | 每隔 93 ms 改宽一次，共 40 次，用于隔离输入 |
| resize | 以 60 次/秒为目标在 950–1480 逻辑像素之间往返，共 160 次，结束后恢复原始尺寸 |
| sidebar | 在简体中文界面点击侧栏开关 8 次，间隔 440 ms |
| manual | 保持原始窗口，记录约 4 秒手动交互 |

## 阅读

将 `profile.perfetto-trace` 拖进 Perfetto UI 或 Shapez Profiler 的原生查看器。搜索 `Frame path`、`CrRendererMain`、`Compositor`、`CrGpuMain`、`GPU /`、`V8 /`。点击 CPU 样本查看原生栈，V8 关联样本的标记带时间差。在 SQL 查询页用 queries 下的查询，或执行以下命令。

```powershell
& $env:TRACE_PROCESSOR query --format csv -f queries/phases.sql results/drag/profile.perfetto-trace
```

- `frames.csv` 的时间单位为微秒。seq 连接 renderer 的 Commit 与同进程 PipelineReporter。按 Swap 与 DXGI QPC 在 1.5 ms 内唯一匹配，再用同次显示时间在 250 µs 内唯一匹配 DWM。过滤未显示、次序异常和歧义记录。保留原有 Chromium 轨道，能复查未匹配帧。匹配率不能当成帧率。
- `summary.csv` 为已匹配样本各列独立统计，P50、P95 使用排序后从零起的 floor(n × p) 元素。各阶段分位数不能相加。输入只在 step 的 90 ms 窗内有唯一请求时归因。连续缩放可能合帧，从 BeginMainFrame 起报，保留全部原始输入标记。
- DWM GPU 完成作为排除显示尾段的近似终点。尾段仍可能有扫描输出准备等工作，无法保证全部是垂直同步等待。输入前的硬件时间和屏幕像素响应未测。这里测的是带追踪开销的开发版。
- 主线程子阶段是 BeginMainFrame 内同名事件去重后的包含时间，可能相互重叠。零值不排除窗口消息处理时提前布局。GPU active 可跨 Present，不能与墙钟时间相加。
- `js.cpuprofile` 是独立 V8 采样，JS 行号为开发服务器产物。CPU 栈中仅对含 V8 边界的主线程 ETW 样本追加 ±400 µs 内的最近 JS 样本，保留时间差。它是统计关联。D3D11、驱动栈为 CPU 侧调用，DMA 包为按队列上下文与提交号关联的调度区间，不代表每个着色器的独占执行时长。无法由 DMA 包反推某个像素或控件。
- `cpu.etl` 和 `gpu.etl` 是全系统采样，可能含其他进程活动。浏览器 trace 也可能含页面数据和本机路径。结果和符号保存在忽略目录，勿上传原始采集物。异常强制终止后用 `xperf -loggers` 检查自己启动的 NT Kernel Logger 和 MaaDx。

## 轻量复测与帧预算

在录制终端设置 `$env:PROFILE_TIMING_ONLY='1'` 后按上面的命令录制到新目录。此模式只开 Chromium 的部分跟踪类别和两路 PresentMon，不采集内核栈、GPU 调度包和 V8 样本，自动输出计时结果。轻量模式的细项可能缺失，零值不能解释为没有开销。用 `Remove-Item Env:PROFILE_TIMING_ONLY` 恢复完整采集。轻量录制使用 BeginMainFrame 的 begin_frame_id 关联同一 renderer 的 PipelineReporter，完整录制优先使用 Commit 的 frameSeqId。

- Main to app GPU completion 从主线程帧开始到 PresentMon 的渲染完成，包含排队。App GPU active 是 PresentMon 报告的 GPU 活跃时长，与其他阶段有重叠。
- Main to DWM completion 保留桌面合成之前的等待，单列 Display tail。step 才从独立的 SetWindowPos 算输入延迟。任意两段的分位数都不能直接相加或相减。
- Matched display interval 是相邻成功关联帧的显示时间差，包含缺失匹配和交互停顿，不能直接折算丢帧率。resize 目标输入间隔 16.667 ms，判断 120 Hz 需另外验证显示刷新率和输入频率。
- 用 `trace_processor_shell query --format csv -f queries/renderer.sql OUTPUT/profile.perfetto-trace` 导出相邻主帧结束点之间的任务耗时。按 start_us 对齐 frames.csv。task_us 包含 prior_task_us，后者覆盖当前主帧开始前的 RunTask，含抢占、阻塞及其他工作。窗口可能含多次尺寸更新，也可能跨越空闲期。它用于识别帧外工作，不能直接加到延迟或当作 CPU 独占时间。

## 分析合成等待

`frame-profile OUTPUT timings` 用已有的 run.json、webview.pftrace、app.csv、desktop.csv 重新生成 frames.csv 和 summary.csv，保留原始录制和混合栈。04a/04b 拆开提交至 Viz 接收及接收至绘制。07a/07b 按匹配桌面帧的 Present 切分。07a 为有符号偏移，包含排队及合成工作。07b 仅表示 Present 后的剩余 GPU 时间。它们都不能代表 DWM 总计算量。

完整跟踪中，receive_to_next_begin_us 在接收至绘制之间出现 Waiting for next BeginFrame 和同轨后续 DisplayScheduler::BeginFrame 时才填值。这些标记没有 surface ID，表示时间重合。缺少标记时留空。feedback_to_display_us 为 PresentMon 显示时间减 Chromium 呈现反馈，不能再加到总耗时上。独立翻转可能没有可匹配的 DWM 帧，此时需要直接看 app.csv 的 PresentMode。

## 查看 Viz 每一轮实际采用的内容

对完整录制运行 `trace_processor_shell query --format csv -f queries/surfaces.sql OUTPUT/profile.perfetto-trace`。每行是一次聚合引用的一个 Surface 帧，按 Graphics.Pipeline 的 trace ID 连接接收事件与 PipelineReporter。tick 为 Viz 本轮 BeginFrame 序号，seq 为选中内容的来源序号。仅对同一 BeginFrame 源比较序号，静态 Surface 跨轮复用很正常。regular_after_tick_us 为首次常规截止时间相对实际调度回调的偏移，decision_after_tick_us 为实际进入截止处理的偏移。current_tick_send_minus_ack_us 比较该生产线程在当前轮首次派发主帧与首次收到合成帧确认的先后，正值表示先收到确认。缺事件时留空。多显示器、多生产者或多次派发要结合原始轨道核对。

## 复现单次超时后的 Viz 调度

`frame-profile OUTPUT stall` 使用 resize 的输入序列，在第 32 次页面 resize 回调中忙等一次。默认 12 ms，通过 `PROFILE_STALL_MS` 指定 1 到 50 的整数。用 Stall start、Stall end 查看实测时长。回调与窗口请求可能合并。轻量模式也记录 viz 和 graphics.pipeline，便于复用 surfaces.sql。比较相同版本、负载、窗口和录制配置。

实验组可在启动测试进程前把 `--run-all-compositor-stages-before-draw` 追加到该终端的 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`。重启独立开发窗口，确认子进程参数和 deadline 变化。该开关会让合成器等待各阶段，重负载下可能造成阻塞。对照组去掉它并重启。比较输入序列完成时间、首次采用的不同 Surface 帧数、同轮比例、最长连续旧帧数和显示延迟，避免把等待移到上游当成收益。

## 区分提前确认与快速绘制

运行 `trace_processor_shell query --format csv -f queries/ack.sql OUTPUT/profile.perfetto-trace`。在 Compositor 轨道按顺序配对提交与确认，借助 Surface 帧 ID 查 Viz 收到内容和首次聚合的时间。receive_to_ack_us 短也可能是因为 Viz 很快画完。ack_minus_first_use_us 为负才表示在聚合记录开始前收到 ACK，留出时间误差后再判断，未找到聚合时保持空值。ACK 没有帧 ID，要求轨道在录制开始时无在途帧、事件完整；查询排除观测到的重叠和多重 ACK，不能证明 Chromium 内部选择了哪个分支。

## 只测窗口缩放的呈现节奏

主桌面保持唯一的 mxu 开发窗口可见、非最大化，打开待测页面，按上文设置 PRESENTMON。无需调试端口或符号。用有 PresentMon 采集权限的终端在本目录运行。

```powershell
cargo run --locked -- results/normal cadence60
cargo run --locked -- results/pressure cadence
```

两者都在 950–1480 DIP 间往返两次，目标分别为每秒 60 / 240 次同步 SetWindowPos。调用阻塞会延长总时长，故同时报告首末调用间隔。按输入时间窗内该 WebView2 GPU 进程的 PresentMon 显示时间排序，排除丢弃、合并相同时间戳，输出平均 FPS、超过 25 ms 的间隔次数和最长间隔。25 ms 是针对 60 Hz 的观察阈值。关闭其他浮窗以免混入别的交换链。显示事件不能证明每帧都采用了最新尺寸。原始数据在 app.csv 和 run.json。

用完整混合栈分析高频缩放时，将上文 resize 换为 pressure。目标每秒 240 次同步请求，仍以 run.json 的实际输入时间为准。依赖、符号和调试端口同完整录制。完整录制会改变帧节奏，验证时另跑 cadence。

对有尺寸输入的录制，intervals.csv 按 PresentMon 显示时刻输出相邻间隔，包括没有匹配 Chromium 的帧。interval_us = present_spacing_us + queue_delta_us。后者是两次从 Present 到显示所用时间的差，包含 GPU、桌面合成及刷新等待，不单指排队。dropped_between 统计两次 Present 之间同一 GPU 进程中被丢弃的提交。多个交换链同刻显示或提交顺序不明时留空。按 display_us 对齐 frames.csv，不能把缺少匹配当作掉帧。

## 不开调试端口的系统 Profile

使用与 pressure 相同的高频改宽序列，录制 PresentMon、ETW CPU 调用栈和 DxgKrnl DMA。无需重启现有开发窗口。沿用上面的 PRESENTMON、PROFILE_SYMBOLS 和采集权限设置。

```powershell
$env:PROFILE_APP = (Get-Process mxu).Path
cargo run --locked -- results/native-resize native
```

PROFILE_APP 可选，指向这次录制实际运行的 mxu.exe。分析器校验旁边的 mxu.pdb 与 EXE 的 CodeView GUID 后解析 Rust 函数。重新编译后导出旧 ETL 时请指定原始版本，不确定时移除该环境变量。GUI 提权运行时在同等权限的终端获取路径。该变量也适用于完整混合栈录制。

native 输出 profile.perfetto-trace、app.csv、intervals.csv 和 run.json。它不包含 Chromium 内部事件、V8 或桌面 Present，不能替代完整的 pressure 录制。ETL 可能包含其他进程和文件路径，请留在本机。

### 按交换链核对长帧

运行 `frame-profile OUTPUT intervals` 从现有 run.json 和 app.csv 重算显示节奏，无需调试端口或再次操作窗口。intervals.csv 保留跨链显示间隔，previous_chain 和 chain 记录前后交换链地址。跨链时提交和排队归因留空。latest_requested_width_px 是显示时刻之前最后请求的物理宽度，不能代替实际画面宽度。

chain-intervals.csv 分别列出各交换链相邻显示事件。dropped_between 只计同链两次提交之间被丢弃的 Present。max_present_gap_us 把这些提交也算进去，取最长的相邻提交间隔。同链可能暂时停用，不能把单链沉默时间直接当作用户看到的卡顿。丢弃和长提交间隔可能同时发生。

gap-presents.csv 按显示间隔的结束时间 display_us 分组，列出超过 25 ms 且两端帧唯一的长间隔。previous 和 next 是两端真正显示的提交，dropped 仅列出同一交换链上二者之间被丢弃的提交。present_from_previous_display_us 以先前显示为零点，负值表示已经提前提交。用 present_us 和 gpu_ready_us 对齐同轮 Perfetto 时间轴。跨链时只列端点，不能推断中间没有丢帧。

对混合栈录制执行 `trace_processor_shell query --format csv -f queries/resize-gaps.sql OUTPUT/profile.perfetto-trace`。按 display_us 对齐 gap-presents.csv。查询列出显示空档期间开始的主帧、浏览器合成和 Viz 事件。因显示滞后，真正需要分析的工作可能更早，进一步查看 previous 到 next 的 present_us 范围。事件条数不等于丢帧数。

### 单独构建可录制的 Windows Release

环境变量未传到 WebView2 时，可在 client 目录用 PowerShell 给本地测试构建传入窗口参数。保留当前主窗口配置及本机观察到的 WebView2 参数。仅在隔离的测试目录运行，调试端口仅用于本机采集，测完关闭。默认产物仍写在 target/release，不能发布这份测试包。采集后运行 `pnpm build:app` 恢复正常构建。

```powershell
$windows = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json -AsHashtable).app.windows
$main = $windows | Where-Object label -eq main
$main.additionalBrowserArgs = '--remote-debugging-port=19349 --autoplay-policy=no-user-gesture-required --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection'
$config = @{ app = @{ windows = $windows } } | ConvertTo-Json -Depth 10 -Compress
node node_modules/@tauri-apps/cli/tauri.js build --no-bundle --config $config '--' --locked
```
