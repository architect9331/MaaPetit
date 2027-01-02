# 自动化性能回放

在 Windows 的测试桌面运行一次命令，生成可离线打开的本地回放。Rust 负责启动任务、录制当前会话的主显示器、解析符号、合并轨道和导出。TraceEvent 读取 ETL，Python 探针通过本次命令的 PYTHONPATH 加载。被测脚本无需依赖 MaaPetit。

准备 Rust、Windows Performance Toolkit 的 xperf 和 .NET 10 SDK。在仓库根目录用提升权限的 PowerShell 运行以下示例。输出目录必须尚不存在。

```powershell
cargo build --release --manifest-path tools/profiler/Cargo.toml
$recorder = ".\tools\profiler\target\release\maapetit-profiler.exe"
& $recorder --out "$env:TEMP\orchard-trace" -- .\.venv\Scripts\python.exe -m pytest tests/test_orchard_harvest.py -q
```

打开输出目录里的 `index.html`。滚轮缩放，拖动平移，点击轨道定位。空格切换播放，方向键逐帧移动。两个线程菜单分别限定语言和原生栈。显示的两条栈可能来自不同线程，查看线程号和采样时刻后再判断调用关系。

- 在 `--` 前可重复传入 `--pid 1234`，把已经运行的客户端等进程加入原生轨道。命令本身以及写出采样的 Python 进程会自动加入。等待被测命令退出才会停止录制，启动后立即退出的启动器会截断记录。
- 用 `--symbols C:\symbols` 指向与本次构建匹配的 PDB 目录。按模块文件名查找，不检查 GUID。缺少符号时保留模块名和偏移。
- WGC 帧时间戳、ETW 事件和 Python 采样使用同机 QPC。Python 每隔约 2 ms 尝试取栈，受 GIL 调度影响。隔离模式、禁用 site 或覆盖 PYTHONPATH 的子进程可能缺少 Python 栈。切出记录包含就绪等待和抢占，不能直接当作游戏耗时。
- 默认只录制桌面和原生、Python 轨道。专门的游戏条件标记、多窗口录像和 WebView JS 采样需要额外采集。采集器自身也会影响被测负载。对比时请保持构建、入口、显示设置和采集项目一致。

**隐私和清理**　请使用独立测试桌面，命令会继承提升的权限。录屏覆盖整个主显示器，内核 ETL 在筛选进程前会记录系统范围的活动。原始数据、调用栈和视频均留在输出目录，请勿直接公开或提交。不要与其他内核采集并行使用。正常结束会关闭本次启动的内核跟踪。若强制中断，用 `xperf -loggers` 核实本次内核会话仍在运行后再用 `xperf -stop` 停止。
