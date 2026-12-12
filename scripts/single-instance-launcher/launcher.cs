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
//     数秒内优雅收尾，周期调度 30s 内重启加载新代码）并激活既有窗口，不产生多开；
//     核心未运行 → 启动核心。
//   - 带参数（如 --mouse-guard 内部派生）→ 原样转发给核心，不做任何拦截。
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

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
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr h, int cmd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int L, T, R, B; }

    private const uint WM_SYSCOMMAND = 0x0112;
    private static readonly IntPtr SC_RESTORE = new IntPtr(0xF120);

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
            IntPtr wnd = FindMainWindow(corePid);
            if (wnd != IntPtr.Zero)
            {
                // 托盘/最小化窗口对 ShowWindow(SW_RESTORE) 无响应，需补发 WM_SYSCOMMAND SC_RESTORE。
                ShowWindow(wnd, 9);                                    // SW_RESTORE
                SendMessage(wnd, WM_SYSCOMMAND, SC_RESTORE, IntPtr.Zero);
                SetWindowPos(wnd, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040); // NOSIZE|NOMOVE|SHOWWINDOW
                SetForegroundWindow(wnd);
            }
            return;
        }
        StartCore(core, new string[0]);
    }

    // 主窗口选择：优先带标题的顶层窗口（托盘/最小化时标题仍在，且 .NET MainWindowHandle
    // 可能选中无标题的附属小窗口），其次最大可见窗口，最后 MainWindowHandle。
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
