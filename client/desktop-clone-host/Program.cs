using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MaaPetit.DesktopCloneHost
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            if (args.Length != 1 || !File.Exists(args[0]))
            {
                MessageBox.Show(
                    "MaaPetit.exe could not be found.",
                    "MaaPetit Desktop Clone",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return;
            }

            try
            {
                EnableWindowsChildSessions();
            }
            catch (Exception exception)
            {
                MessageBox.Show(
                    exception.Message,
                    "MaaPetit Desktop Clone",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new DesktopCloneForm(Path.GetFullPath(args[0])));
        }

        /// <summary>
        /// Child Sessions 是 Windows 未公开的 RDP 多会话能力，必须先以管理员权限启用。
        /// </summary>
        private static void EnableWindowsChildSessions()
        {
            if (!WTSEnableChildSessions(true))
            {
                throw new Win32Exception(
                    Marshal.GetLastWin32Error(),
                    "Windows 无法启用 Child Session。请确认已授予管理员权限。");
            }

            bool enabled;
            if (!WTSIsChildSessionsEnabled(out enabled) || !enabled)
            {
                var error = Marshal.GetLastWin32Error();
                throw new Win32Exception(
                    error,
                    "Windows 未确认 Child Session 已启用。");
            }
        }

        [DllImport("wtsapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool WTSEnableChildSessions(
            [MarshalAs(UnmanagedType.Bool)] bool enable);

        [DllImport("wtsapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool WTSIsChildSessionsEnabled(out bool enabled);
    }
}
