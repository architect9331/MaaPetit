// Windows 单实例 + 双击热更新启动器（参考实现，需自行编译部署）
//
// 部署方式（配合开发者模式热更新使用）：
//   1. 将真正的 MaaPetit.exe 重命名为 MaaPetit.core.exe；
//   2. 用本文件编译出的无窗口 exe 替换原 MaaPetit.exe（csc /target:winexe）；
//   3. 可选：把 ASCII 字节 "MAAPETIT_MOUSE_GUARD_NATIVE_V1\0" 追加到启动器 exe 尾部，
//      以通过 mouse_guard 的宿主能力检查。
//
// 行为：
//   - 双击（无参数）：核心进程已在运行 → 写 code_reload.marker（运行中的巡逻任务
//     数秒内优雅收尾，周期调度 30s 内重启加载新代码）；窗口已显示则直接置前台，
//     窗口收在托盘则模拟"双击托盘图标"由程序自身恢复（避免外部 ShowWindow 导致
//     程序内部窗口状态脱节、X 按钮失灵）；不产生多开实例。
//   - 核心未运行 → 启动核心。
//   - 带参数（如 --mouse-guard 内部派生）→ 原样转发给核心，不做任何拦截。
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class Program
{
    private const string CoreExeName = "MaaPetit.core.exe";
    private const string MarkerName = "code_reload.marker";

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc cb, IntPtr lp);
    private delegate bool EnumProc(IntPtr h, IntPtr lp);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("shell32.dll")] private static extern int Shell_NotifyIconGetRect(ref NOTIFYICONIDENTIFIER id, out RECT rect);

    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NOTIFYICONIDENTIFIER
    {
        public uint cbSize;
        public IntPtr hWnd;
        public uint uID;
        public Guid guidItem;
    }

    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;

    private static string _dir = "";

    private static void Main(string[] args)
    {
        _dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        string core = Path.Combine(_dir, CoreExeName);

        if (args.Length > 0)  // 内部派生（--mouse-guard 等）：原样转发
        {
            StartCore(core, args);
            return;
        }

        int corePid = FindPid("MaaPetit.core");
        if (corePid > 0)
        {
            WriteMarker();
            IntPtr main = FindMainWindow(corePid);
            if (main == IntPtr.Zero) return;
            if (IsWindowVisible(main))
            {
                // 窗口已显示：只置前台，不动显示状态（避免脱节）。
                SetForegroundWindow(main);
                return;
            }
            // 窗口收在托盘：模拟双击托盘图标，由程序自身恢复（内部状态一致，X 不会失灵）。
            RECT tray;
            if (FindTrayIcon(corePid, out tray))
            {
                DoubleClickAt((tray.L + tray.R) / 2, (tray.T + tray.B) / 2);
                Thread.Sleep(700);
                if (!IsWindowVisible(main))
                {
                    // 有的托盘实现是单击显示：再补一发单击。
                    ClickAt((tray.L + tray.R) / 2, (tray.T + tray.B) / 2);
                }
            }
            return;
        }
        StartCore(core, new string[0]);
    }

    // 主窗口选择：优先带标题的顶层窗口（.NET MainWindowHandle 可能选中无标题附属小窗口）。
    private static IntPtr FindMainWindow(int pid)
    {
        IntPtr titled = IntPtr.Zero;
        IntPtr largestVisible = IntPtr.Zero;
        long bestArea = -1;
        EnumWindows(delegate (IntPtr h, IntPtr lp)
        {
            uint wpid;
            GetWindowThreadProcessId(h, out wpid);
            if (wpid == (uint)pid)
            {
                if (titled == IntPtr.Zero && GetWindowTextLength(h) > 0)
                    titled = h;
                if (IsWindowVisible(h))
                {
                    RECT r;
                    if (GetWindowRect(h, out r))
                    {
                        long area = (long)(r.R - r.L) * (r.B - r.T);
                        if (area > bestArea)
                        {
                            largestVisible = h;
                            bestArea = area;
                        }
                    }
                }
            }
            return true;
        }, IntPtr.Zero);
        if (titled != IntPtr.Zero) return titled;
        if (largestVisible != IntPtr.Zero) return largestVisible;
        foreach (Process p in Process.GetProcessesByName("MaaPetit.core"))
        {
            try
            {
                if (p.Id == pid && p.MainWindowHandle != IntPtr.Zero)
                    return p.MainWindowHandle;
            }
            catch { }
        }
        return IntPtr.Zero;
    }

    // 遍历核心进程的所有窗口，用 Shell_NotifyIconGetRect 找出真实托盘图标位置。
    private static RECT _trayRect;
    private static bool _trayHit;

    private static bool FindTrayIcon(int pid, out RECT found)
    {
        _trayHit = false;
        _trayRect = default(RECT);
        EnumWindows(delegate (IntPtr h, IntPtr lp)
        {
            if (_trayHit) return true;
            uint wpid;
            GetWindowThreadProcessId(h, out wpid);
            if (wpid != (uint)pid) return true;
            for (uint uid = 0; uid <= 16; uid++)
            {
                NOTIFYICONIDENTIFIER id = new NOTIFYICONIDENTIFIER();
                id.cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONIDENTIFIER));
                id.hWnd = h;
                id.uID = uid;
                RECT r;
                if (Shell_NotifyIconGetRect(ref id, out r) != 0 && (r.R - r.L) > 0 && (r.B - r.T) > 0)
                {
                    _trayRect = r;
                    _trayHit = true;
                    return true;
                }
            }
            return true;
        }, IntPtr.Zero);
        found = _trayRect;
        return _trayHit;
    }

    private static void ClickAt(int x, int y)
    {
        SetCursorPos(x, y);
        Thread.Sleep(60);
        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
        Thread.Sleep(40);
        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    }

    private static void DoubleClickAt(int x, int y)
    {
        ClickAt(x, y);
        Thread.Sleep(60);
        ClickAt(x, y);
    }

    private static void WriteMarker()
    {
        try
        {
            string marker = Path.Combine(_dir, MarkerName);
            File.WriteAllText(marker, "reload\n", new UTF8Encoding(false));
            File.SetLastWriteTimeUtc(marker, DateTime.UtcNow);
        }
        catch { }
    }

    private static int FindPid(string name)
    {
        foreach (Process p in Process.GetProcessesByName(name))
        {
            try { return p.Id; } catch { }
        }
        return 0;
    }

    private static void StartCore(string core, string[] args)
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = core,
                WorkingDirectory = _dir,
                UseShellExecute = false,
                Arguments = string.Join(" ", Array.ConvertAll(args, QuoteArg)),
            };
            Process.Start(psi);
        }
        catch { }
    }

    private static string QuoteArg(string a)
    {
        if (a.IndexOfAny(new[] { ' ', '"', '\t' }) < 0) return a;
        return "\"" + a.Replace("\"", "\\\"") + "\"";
    }
}
