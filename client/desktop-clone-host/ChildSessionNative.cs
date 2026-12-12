using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace MaaPetit.DesktopCloneHost
{
    /// <summary>
    /// 桌面分身使用的 WTS 与 RDP 原生查询。
    /// </summary>
    internal static class ChildSessionNative
    {
        private const int DefaultRdpPort = 3389;
        private const int ErrorNotFound = 1168;
        private const string RdpTcpRegistryPath =
            @"SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp";

        [DllImport("wtsapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool WTSGetChildSessionId(out uint sessionId);

        [DllImport("wtsapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool WTSLogoffSession(
            IntPtr serverHandle,
            uint sessionId,
            [MarshalAs(UnmanagedType.Bool)] bool wait);

        /// <summary>
        /// 返回当前进程所属主机的 Child Session ID。
        /// </summary>
        internal static uint? TryGetChildSessionId()
        {
            uint sessionId;
            return WTSGetChildSessionId(out sessionId) && sessionId != uint.MaxValue
                ? sessionId
                : (uint?)null;
        }

        /// <summary>
        /// 注销指定的 Child Session，并校验会话没有被替换。
        /// </summary>
        internal static uint? TerminateChildSession(uint? expectedSessionId, bool wait)
        {
            uint sessionId;
            if (!WTSGetChildSessionId(out sessionId))
            {
                var error = Marshal.GetLastWin32Error();
                if (error == ErrorNotFound)
                {
                    return null;
                }

                throw new Win32Exception(error, "无法读取 RDP Child Session ID。");
            }

            if (sessionId == uint.MaxValue)
            {
                return null;
            }

            if (expectedSessionId.HasValue && expectedSessionId.Value != sessionId)
            {
                throw new InvalidOperationException(
                    "桌面分身会话已从 " + expectedSessionId.Value +
                    " 变更为 " + sessionId + "，已取消注销操作。");
            }

            if (!WTSLogoffSession(IntPtr.Zero, sessionId, wait))
            {
                var error = Marshal.GetLastWin32Error();
                if (error != ErrorNotFound)
                {
                    throw new Win32Exception(
                        error,
                        "无法注销 Child Session " + sessionId + "。");
                }
            }

            return sessionId;
        }

        /// <summary>
        /// 读取系统 RDP 监听端口。
        /// </summary>
        internal static int GetConfiguredRdpPort()
        {
            try
            {
                using (var key = Registry.LocalMachine.OpenSubKey(RdpTcpRegistryPath))
                {
                    var value = key == null ? null : key.GetValue("PortNumber");
                    if (value is int && (int)value > 0 && (int)value <= ushort.MaxValue)
                    {
                        return (int)value;
                    }
                }
            }
            catch (Exception exception)
                when (exception is UnauthorizedAccessException || exception is System.IO.IOException)
            {
                // 读取失败时回退到标准 RDP 端口。
            }

            return DefaultRdpPort;
        }
    }
}
