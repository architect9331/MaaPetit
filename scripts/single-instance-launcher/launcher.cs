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
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);

    private static string _dir = "";
    private static IntPtr _bestTitled, _bestVisible, _bestAny;

    private static void Main(string[] args)
    {
        _dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        string core = Path.Combine(_dir, CoreExeName);

        if (args.Length > 0)  // 内部派生（--mouse-guard 等）：原样转发
        {
            StartCore(core, args);
            return;
        }

        int corePid = FindPid(Path.GetFileNameWithoutExtension(CoreExeName));
        if (corePid > 0)
        {
            WriteMarker();
            _bestTitled = _bestVisible = _bestAny = IntPtr.Zero;
            EnumWindows(delegate (IntPtr h, IntPtr l)
            {
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if (pid == (uint)corePid)
                {
                    if (_bestTitled == IntPtr.Zero && GetWindowTextLength(h) > 0 && IsWindowVisible(h)) _bestTitled = h;
                    if (_bestVisible == IntPtr.Zero && IsWindowVisible(h)) _bestVisible = h;
                    if (_bestAny == IntPtr.Zero) _bestAny = h;
                }
                return true;
            }, IntPtr.Zero);
            Activate(_bestTitled != IntPtr.Zero ? _bestTitled : (_bestVisible != IntPtr.Zero ? _bestVisible : _bestAny));
            return;
        }
        StartCore(core, new string[0]);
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

    private static void Activate(IntPtr h)
    {
        if (h == IntPtr.Zero) return;
        ShowWindow(h, 9);                          // SW_RESTORE
        SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002);  // NOSIZE|NOMOVE 置顶一次
        SetForegroundWindow(h);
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
