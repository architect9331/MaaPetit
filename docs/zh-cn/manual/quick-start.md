# 快速开始与安装

## 环境要求

- Windows 10 / 11 x64（Linux 见[连接文档](connection.md#linuxgnome-wayland连接与验证)）。
- 《星布谷地》PC 端（支持国服与国际服），画面支持 **16:9 窗口** 或 **16:10 全屏**。
- 建议关闭 NVIDIA Game Filter 等显卡滤镜与第三方准星/帧率叠加层（Windows 系统 HDR 可直接开着）。
- 若游戏以管理员权限运行，请右键 `MaaPetit.exe`「以管理员身份运行」。

## 下载与安装

1. 从 [GitHub Releases](https://github.com/architect9331/MaaPetit/releases) 或 [Mirror酱](https://mirrorchyan.com/zh/projects?rid=MaaPetit&source=maapetit_readme) 下载 `MaaPetit-v*-win-x86_64.zip`（便携包）或 `*-setup.exe`（安装器）。
2. 便携包需**完整解压**到独立普通目录（如 `D:\Tools\MaaPetit`），不要在压缩包内直接双击，也不要放进 `C:\Program Files` 或 `C:\Windows`。
3. 缺失运行库时按弹窗提示安装最新的 [Visual C++ 运行库（x64）](https://aka.ms/vc14/vc_redist.x64.exe) 并重启电脑。

## 首次启动

1. 运行 `MaaPetit.exe` 并确认使用须知。
2. 打开游戏并进入可操作画面（不要最小化窗口）。
3. 在「设置 → 任务设置 → 运行行为 → 游戏画面配置」选对 `16:9 窗口（默认）` 或 `16:10 全屏`；如改过游戏按键，在「游戏键位与对话辅助」同步。
4. 切到顶部所需预设页签，勾选任务后点「开始任务」（或按 `F10`）。

![首次打开时的使用须知](../../images/first-run-notice.png)

> [!NOTE]
> MaaPetit 仅通过图像识别与键鼠模拟操作游戏，不修改客户端文件也不读写内存；使用第三方自动化工具的风险请自行评估。
