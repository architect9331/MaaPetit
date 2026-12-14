# 常见问题与排障

## 启动提示「框架加载失败」或「运行库版本过旧」

- 按弹窗引导安装最新 [Visual C++ 运行库（x64）](https://aka.ms/vc14/vc_redist.x64.exe) 后**重启电脑**。
- 确认已完整解压到独立普通目录（不要在压缩包内运行，不要放 `C:\Program Files`），并将目录加入安全软件白名单。

## 点「开始任务」卡在启动中，或提示「已有任务正在启动」

- 在安装目录测试内置 Python：

```powershell
.\python\python.exe -c "import sys;print(sys.version)"
```

- 若无输出或报缺 DLL，说明解压不全或被杀软隔离，加白名单后重新解压完整运行包。

## 点「开始任务」立即闪退

确认目录不在受保护路径且未被杀软拦截；若仍闪退，可临时开启「**设置 → 调试 → 通信兼容模式**」（平时保持关闭）。

## 「未找到窗口」或截图全黑

- 确认游戏**未最小化**；若游戏以管理员运行，请同样以管理员运行 `MaaPetit.exe`。
- 多显示器或双显卡笔记本，将游戏移回主屏或切换一次窗口/全屏后重连。

## 开启 Windows HDR 后过曝、发白或偏色

- 在「**设置 → 通用 → HDR 画面兼容（Windows）**」尝试切为 `强制 HDR 浮点采集`，并拖动「**HDR 亮度补偿**」（`50%~150%`）即时微调。
- 关闭显卡滤镜与异常叠加的 Windows Auto HDR；仍异常时将采集模式设为 `关闭（保持 SDR）` 并在系统关闭 HDR 后重连。

## 识别正常，但点击或按键无反应

- **权限不足**：以管理员身份运行 `MaaPetit.exe`。
- **键位不一致**：到「设置 → 任务设置 → 游戏键位与对话辅助」核对手机/地图/背包/交互键。
- **误用后台模式**：3D 寻路和钓鱼不支持「后台运行（借用鼠标）」，需改回 `自动暂停` 或 `回到游戏`。

## 海岸巡逻不抛竿、误抛或原地停住

- 核对「游戏画面配置」（`16:9 窗口` / `16:10 全屏`），拉远镜头并关闭显卡滤镜。
- 淡水点请用「定点自动钓鱼」，星空街市运河请用「星空街市绕桥自动钓鱼」。
- 检查「鱼影目标策略」是否设成了 `仅钓金边高品质鱼影`（会主动跳过普通鱼影）。

## 饥饿值为 0 时没有自动吃食物

确认游戏右下角 `Z` 键槽位有料理、且画面无大地图或弹窗遮挡；若菜单遮挡，关闭后下一轮会自动补吃。

## 杀毒软件误报

开源项目无商业 EV 签名且含窗口捕获与模拟输入，可能触发启发式误报。请从官方 [GitHub Releases](https://github.com/architect9331/MaaPetit/releases) 或 [Mirror酱](https://mirrorchyan.com/zh/projects?rid=MaaPetit&source=maapetit_readme) 下载并将安装目录加入白名单。

## Linux（GNOME Wayland）常见问题

- **点击偏移或提示 `1152×720` 比例不符**：16:10 全屏需选 `16:10 全屏`，ScreenCast 弹窗需共享**整个显示器**并填对屏幕像素宽高。
- **`petit_linux_portal` 权限失败**：确保当前用户可读写 `/dev/uinput`，或改用 `gamescope` 模式。
- **`gamescope` 刷不到实例**：Flatpak 启动器请从宿主机用 `gamescope` 包装启动（见[连接文档](connection.md#linuxgnome-wayland连接与验证)），并用以下命令检查：

```bash
ls -la /run/user/$(id -u)/gamescope*
pw-cli list-objects Node | grep -i gamescope
```

- **Python 依赖报错**：在仓库根目录运行 `uv sync`（见[本地构建与打包](../develop/build.md#linux实验性)）。「启动游戏」与「关闭游戏」在 Linux 下默认隐藏。

## 如何反馈 Bug

1. 打开「**设置 → 调试 → 导出日志**」打包诊断压缩包（上限 `24.5 MB`，已自动遮黑右下角 UID）。
2. 提交到 [GitHub Issues](https://github.com/architect9331/MaaPetit/issues) 或用户 QQ 群（`1131051992` / `1139251633` / `1129074063`），注明分辨率/比例、HDR 状态与异常地点。
