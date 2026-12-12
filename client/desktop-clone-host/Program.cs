using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading.Tasks;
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

        private static void EnableWindowsChildSessions()
        {
            if (!WTSEnableChildSessions(true))
            {
                throw new Win32Exception(
                    Marshal.GetLastWin32Error(),
                    "Windows 无法启用 Child Session。请确认已通过 UAC 授予管理员权限。");
            }

            bool enabled;
            if (!WTSIsChildSessionsEnabled(out enabled) || !enabled)
            {
                var error = Marshal.GetLastWin32Error();
                throw new Win32Exception(
                    error,
                    "Windows 未确认 Child Session 已启用。请确认当前进程具有管理员权限。");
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

    internal sealed class DesktopCloneForm : Form
    {
        private const int SchedulerUserNotLoggedOn = unchecked((int)0x80041320);
        private const int SchedulerInvalidArgument = unchecked((int)0x80070057);
        private const int TaskStateQueued = 2;
        private const int TaskStateRunning = 4;

        private readonly string _executablePath;
        private readonly RdpClient _rdpClient;
        private readonly Label _statusLabel;
        private readonly System.Windows.Forms.Timer _statusTimer;
        private readonly DateTime _connectStartedAt = DateTime.UtcNow;
        private DateTime? _childSessionWaitStartedAt;
        private uint? _childSessionId;
        private bool _childLaunchStarted;

        internal DesktopCloneForm(string executablePath)
        {
            _executablePath = executablePath;
            Text = IsChinese() ? "MaaPetit 桌面分身" : "MaaPetit Desktop Clone";
            FormBorderStyle = FormBorderStyle.Sizable;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new System.Drawing.Size(1280, 720);
            MinimumSize = new System.Drawing.Size(800, 480);
            BackColor = System.Drawing.Color.Black;
            Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);

            _statusLabel = new Label
            {
                AutoSize = true,
                BackColor = System.Drawing.Color.FromArgb(200, 24, 24, 24),
                ForeColor = System.Drawing.Color.White,
                Location = new System.Drawing.Point(8, 8),
                Padding = new Padding(8, 6, 8, 6),
                Text = IsChinese() ? "正在连接 Windows 子会话…" : "Connecting to Windows child session…"
            };
            _rdpClient = new RdpClient { Dock = DockStyle.Fill };
            Controls.Add(_rdpClient);
            Controls.Add(_statusLabel);
            _statusLabel.BringToFront();

            _statusTimer = new System.Windows.Forms.Timer { Interval = 500 };
            _statusTimer.Tick += OnStatusTimerTick;
            Load += OnFormLoaded;
            FormClosing += OnFormClosing;
        }

        private static bool IsChinese()
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals(
                "zh",
                StringComparison.OrdinalIgnoreCase);
        }

        private void OnFormLoaded(object sender, EventArgs e)
        {
            try
            {
                _rdpClient.ConnectToChildSession();
                _statusTimer.Start();
            }
            catch (Exception exception)
            {
                ShowError(exception);
            }
        }

        private void OnStatusTimerTick(object sender, EventArgs e)
        {
            try
            {
                if (_rdpClient.Connected)
                {
                    if (!_childLaunchStarted)
                    {
                        uint sessionId;
                        int errorCode;
                        if (!TryGetChildSessionId(out sessionId, out errorCode))
                        {
                            if (!_childSessionWaitStartedAt.HasValue)
                            {
                                _childSessionWaitStartedAt = DateTime.UtcNow;
                            }

                            if (DateTime.UtcNow - _childSessionWaitStartedAt.Value <
                                TimeSpan.FromSeconds(10))
                            {
                                _statusLabel.Text = IsChinese()
                                    ? "已连接，正在等待 Windows 创建分身会话…"
                                    : "Connected. Waiting for Windows to create the child session…";
                                return;
                            }

                            _statusTimer.Stop();
                            var detail = errorCode == 0
                                ? (IsChinese()
                                    ? "Windows 返回了“无会话”值。"
                                    : "Windows returned the no-session value.")
                                : new Win32Exception(errorCode).Message +
                                    " (Win32 error " + errorCode + ")";
                            ShowError(new InvalidOperationException(IsChinese()
                                ? "RDP 已连接，但等待 10 秒后 Windows 仍未返回 Child Session ID。" + detail
                                : "RDP connected, but Windows did not provide a Child Session ID within 10 seconds. " + detail));
                            return;
                        }

                        _childLaunchStarted = true;
                        _childSessionId = sessionId;
                        _statusLabel.Text = IsChinese()
                            ? "已连接，正在等待分身用户会话就绪…"
                            : "Connected. Waiting for the child user session to be ready…";
                        Task.Run(() => LaunchMaaPetitInSession(sessionId));
                    }

                    return;
                }

                if (DateTime.UtcNow - _connectStartedAt > TimeSpan.FromSeconds(60))
                {
                    _statusTimer.Stop();
                    _statusLabel.Text = IsChinese()
                        ? "连接超时。请关闭此窗口后重试，并检查 Windows 是否支持远程桌面子会话。"
                        : "Connection timed out. Close this window and retry after checking Windows child-session support.";
                }
            }
            catch (Exception exception)
            {
                _statusTimer.Stop();
                ShowError(exception);
            }
        }

        private void LaunchMaaPetitInSession(uint sessionId)
        {
            try
            {
                LaunchWithTemporaryTask(sessionId, _executablePath);
                BeginInvoke((Action)(() =>
                {
                    _statusLabel.Text = IsChinese()
                        ? "已连接，MaaPetit 已在分身会话中启动。"
                        : "Connected. MaaPetit is running in the child session.";
                }));
            }
            catch (Exception exception)
            {
                BeginInvoke((Action)(() => ShowError(exception)));
            }
        }

        private void ShowError(Exception exception)
        {
            _statusLabel.Text = IsChinese()
                ? "桌面分身启动失败：" + exception.Message
                : "Desktop clone failed: " + exception.Message;
        }

        private bool ConfirmCloseWithoutLogoff(string detail)
        {
            var message = IsChinese()
                ? detail + Environment.NewLine + "仍要关闭窗口吗？子会话可能继续运行。"
                : detail + Environment.NewLine + "Close this window anyway? The child session may remain active.";
            var title = IsChinese() ? "MaaPetit 桌面分身" : "MaaPetit Desktop Clone";
            return MessageBox.Show(
                this,
                message,
                title,
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning) == DialogResult.Yes;
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            _statusTimer.Stop();

            if (_childSessionId.HasValue)
            {
                uint currentSessionId;
                if (!WTSGetChildSessionId(out currentSessionId) || currentSessionId != _childSessionId.Value)
                {
                    if (!ConfirmCloseWithoutLogoff(
                        "The child session changed; MaaPetit will not log off a different session."))
                    {
                        e.Cancel = true;
                        return;
                    }
                }
                else if (!WTSLogoffSession(IntPtr.Zero, _childSessionId.Value, true))
                {
                    var error = Marshal.GetLastWin32Error();
                    if (error != 1168 && !ConfirmCloseWithoutLogoff(
                        "Windows could not log off the child session: " + new Win32Exception(error).Message))
                    {
                        e.Cancel = true;
                        return;
                    }
                }
            }

            try
            {
                _rdpClient.Disconnect();
            }
            catch (Exception exception)
            {
                Trace.WriteLine("Failed to disconnect the RDP child-session host: " + exception);
            }

        }

        private static void LaunchWithTemporaryTask(uint sessionId, string executablePath)
        {
            var actualSessionId = GetChildSessionId();
            if (actualSessionId != sessionId)
            {
                throw new InvalidOperationException(
                    "The child session changed before MaaPetit could be started.");
            }

            var schedulerType = Type.GetTypeFromProgID("Schedule.Service");
            if (schedulerType == null)
            {
                throw new InvalidOperationException("Windows Task Scheduler COM service is unavailable.");
            }

            var taskName = "MaaPetit-DesktopClone-" + Guid.NewGuid().ToString("N");
            var accountName = WindowsIdentity.GetCurrent().Name;
            object schedulerObject = null;
            object rootFolderObject = null;
            object taskDefinitionObject = null;
            object actionObject = null;
            object registeredTaskObject = null;
            object runningTaskObject = null;
            var taskRegistered = false;
            var stage = IsChinese() ? "连接任务计划程序" : "connecting to Task Scheduler";

            try
            {
                schedulerObject = Activator.CreateInstance(schedulerType);
                dynamic scheduler = schedulerObject;
                scheduler.Connect();

                stage = IsChinese() ? "创建临时启动任务" : "creating the temporary launch task";
                rootFolderObject = scheduler.GetFolder("\\");
                dynamic rootFolder = rootFolderObject;
                taskDefinitionObject = scheduler.NewTask(0);
                dynamic taskDefinition = taskDefinitionObject;
                taskDefinition.RegistrationInfo.Author = "MaaPetit";
                taskDefinition.RegistrationInfo.Description =
                    "Temporary launch of MaaPetit in a Windows child session";
                taskDefinition.Settings.Enabled = true;
                taskDefinition.Settings.Hidden = true;
                taskDefinition.Settings.AllowDemandStart = true;
                taskDefinition.Settings.DisallowStartIfOnBatteries = false;
                taskDefinition.Settings.StopIfGoingOnBatteries = false;
                taskDefinition.Settings.ExecutionTimeLimit = "PT0S";
                taskDefinition.Principal.UserId = accountName;
                taskDefinition.Principal.LogonType = 3;
                taskDefinition.Principal.RunLevel =
                    new WindowsPrincipal(WindowsIdentity.GetCurrent())
                        .IsInRole(WindowsBuiltInRole.Administrator) ? 1 : 0;

                actionObject = taskDefinition.Actions.Create(0);
                dynamic action = actionObject;
                action.Path = executablePath;
                action.Arguments = "--desktop-clone";
                action.WorkingDirectory = Path.GetDirectoryName(executablePath);

                stage = IsChinese() ? "注册临时启动任务" : "registering the temporary launch task";
                registeredTaskObject = rootFolder.RegisterTaskDefinition(
                    taskName,
                    taskDefinition,
                    2,
                    accountName,
                    null,
                    3,
                    null);
                taskRegistered = true;

                dynamic registeredTask = registeredTaskObject;
                stage = IsChinese() ? "等待分身会话完成登录" : "waiting for the child session to finish signing in";
                var launchDeadline = DateTime.UtcNow.AddMinutes(2);
                Exception retryableLaunchException = null;
                while (DateTime.UtcNow < launchDeadline)
                {
                    stage = IsChinese() ? "检查分身会话 ID" : "checking the child session ID";
                    if (GetChildSessionId() != sessionId)
                    {
                        throw new InvalidOperationException(
                            "The child session changed before MaaPetit could be started.");
                    }

                    try
                    {
                        stage = IsChinese()
                            ? "调用任务计划程序 RunEx"
                            : "calling Task Scheduler RunEx";
                        // RunEx's fourth argument is the optional user; the running task is its COM return value.
                        runningTaskObject = registeredTask.RunEx(null, 4, checked((int)sessionId), null);
                    }
                    catch (Exception exception)
                    {
                        var errorCode = Marshal.GetHRForException(exception);
                        if (errorCode != SchedulerUserNotLoggedOn &&
                            errorCode != SchedulerInvalidArgument)
                        {
                            throw;
                        }

                        retryableLaunchException = exception;
                    }

                    var taskStarted = runningTaskObject != null;
                    if (!taskStarted)
                    {
                        stage = IsChinese()
                            ? "读取任务计划程序任务状态"
                            : "reading the Task Scheduler task state";
                        taskStarted = IsTaskQueuedOrRunning(registeredTask);
                    }

                    if (taskStarted)
                    {
                        stage = IsChinese()
                            ? "等待分身会话中的 MaaPetit 进程"
                            : "waiting for the MaaPetit process in the child session";
                        WaitForMaaPetitProcess(sessionId, executablePath, launchDeadline);
                        return;
                    }

                    System.Threading.Thread.Sleep(1000);
                }

                var timeoutMessage =
                    "The child session did not become ready to start MaaPetit within 2 minutes.";
                if (retryableLaunchException != null)
                {
                    timeoutMessage += " Last Task Scheduler error: " +
                        retryableLaunchException.Message +
                        " (HRESULT 0x" +
                        unchecked((uint)Marshal.GetHRForException(retryableLaunchException))
                            .ToString("X8", CultureInfo.InvariantCulture) +
                        ").";
                }

                throw new TimeoutException(timeoutMessage, retryableLaunchException);
            }
            catch (Exception exception)
            {
                throw new InvalidOperationException(
                    (IsChinese() ? "桌面分身在" : "Desktop Clone failed while ") +
                    stage + (IsChinese() ? "时失败：" : ": ") + DescribeException(exception),
                    exception);
            }
            finally
            {
                if (taskRegistered)
                {
                    ScheduleTaskCleanup(taskName);
                }

                ReleaseComObject(runningTaskObject);
                ReleaseComObject(registeredTaskObject);
                ReleaseComObject(actionObject);
                ReleaseComObject(taskDefinitionObject);
                ReleaseComObject(rootFolderObject);
                ReleaseComObject(schedulerObject);
            }
        }

        private static string DescribeException(Exception exception)
        {
            var details = "";
            while (exception != null)
            {
                if (details.Length > 0)
                {
                    details += " | ";
                }

                details += exception.GetType().Name +
                    " (HRESULT 0x" +
                    unchecked((uint)Marshal.GetHRForException(exception))
                        .ToString("X8", CultureInfo.InvariantCulture) +
                    "): " + exception.Message;
                exception = exception.InnerException;
            }

            return details;
        }

        private static bool IsTaskQueuedOrRunning(dynamic registeredTask)
        {
            var state = Convert.ToInt32(registeredTask.State, CultureInfo.InvariantCulture);
            return state == TaskStateQueued || state == TaskStateRunning;
        }
        private static void ScheduleTaskCleanup(string taskName)
        {
            _ = Task.Run(async () =>
            {
                try
                {
                    // 等待分身中的 MaaPetit 完成启动
                    await Task.Delay(TimeSpan.FromSeconds(45));

                    var schedulerType = Type.GetTypeFromProgID("Schedule.Service");
                    if (schedulerType == null)
                        return;

                    object schedulerObject = null;
                    object rootFolderObject = null;

                    try
                    {
                        schedulerObject = Activator.CreateInstance(schedulerType);
                        dynamic scheduler = schedulerObject;

                        scheduler.Connect();

                        rootFolderObject = scheduler.GetFolder("\\");
                        dynamic rootFolder = rootFolderObject;

                        rootFolder.DeleteTask(taskName, 0);
                    }
                    finally
                    {
                        ReleaseComObject(rootFolderObject);
                        ReleaseComObject(schedulerObject);
                    }
                }
                catch (Exception exception)
                {
                    Trace.WriteLine(
                        "Failed to remove temporary MaaPetit child-session task: " + exception);
                }
            });
        }
        private static void WaitForMaaPetitProcess(uint sessionId, string executablePath, DateTime deadline)
        {
            var processName = Path.GetFileNameWithoutExtension(executablePath);

            do
            {
                foreach (var process in Process.GetProcessesByName(processName))
                {
                    using (process)
                    {
                        try
                        {
                            if (process.SessionId == checked((int)sessionId))
                            {
                                return;
                            }
                        }
                        catch (InvalidOperationException)
                        {
                            Trace.WriteLine("MaaPetit exited while checking the child-session launch.");
                        }
                        catch (Win32Exception exception)
                        {
                            Trace.WriteLine("Could not inspect a MaaPetit process during child-session launch: " + exception);
                        }
                    }
                }

                System.Threading.Thread.Sleep(250);
            }
            while (DateTime.UtcNow < deadline);

            throw new TimeoutException(
                "Task Scheduler accepted the launch request, but no MaaPetit process appeared in child session " +
                sessionId + " within 2 minutes.");
        }

        private static uint GetChildSessionId()
        {
            uint sessionId;
            if (!WTSGetChildSessionId(out sessionId) || sessionId == uint.MaxValue)
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }

            return sessionId;
        }

        private static bool TryGetChildSessionId(out uint sessionId, out int errorCode)
        {
            var succeeded = WTSGetChildSessionId(out sessionId);
            errorCode = succeeded ? 0 : Marshal.GetLastWin32Error();
            return succeeded && sessionId != uint.MaxValue && sessionId != 0;
        }

        private static void ReleaseComObject(object value)
        {
            if (value != null && Marshal.IsComObject(value))
            {
                Marshal.FinalReleaseComObject(value);
            }
        }

        [DllImport("wtsapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool WTSGetChildSessionId(out uint sessionId);

        [DllImport("wtsapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool WTSLogoffSession(
            IntPtr serverHandle,
            uint sessionId,
            [MarshalAs(UnmanagedType.Bool)] bool wait);
    }

    internal sealed class RdpClient : AxHost
    {
        private const string RdpClientClsid = "A0C63C30-F08D-4AB4-907C-34905D770C7D";

        internal RdpClient()
            : base(RdpClientClsid)
        {
        }

        private static bool IsChinese()
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals(
                "zh",
                StringComparison.OrdinalIgnoreCase);
        }

        internal bool Connected
        {
            get
            {
                if (!IsHandleCreated)
                {
                    return false;
                }

                return Convert.ToInt32(GetComProperty(GetOcx(), "Connected"), CultureInfo.InvariantCulture) == 1;
            }
        }

        internal void ConnectToChildSession()
        {
            var stage = IsChinese() ? "初始化 RDP 控件" : "initializing the RDP control";
            try
            {
                var client = GetOcx();
                stage = IsChinese() ? "设置分辨率与 RDP 连接参数" : "setting the display resolution and RDP options";
                SetComProperty(client, "Server", "localhost");
                SetComProperty(client, "DesktopWidth", 1920);
                SetComProperty(client, "DesktopHeight", 1080);
                SetComProperty(client, "ColorDepth", 32);
                SetComProperty(client, "ConnectingText", "Connecting to MaaPetit desktop clone…");
                SetComProperty(client, "DisconnectedText", "MaaPetit desktop clone disconnected");

                var advancedSettings = GetComProperty(client, "AdvancedSettings7");
                if (advancedSettings == null)
                {
                    throw new COMException("The Windows RDP ActiveX control does not expose AdvancedSettings7.");
                }

                SetComProperty(advancedSettings, "RDPPort", GetConfiguredRdpPort());
                SetComProperty(advancedSettings, "EnableCredSspSupport", true);
                SetComProperty(advancedSettings, "SmartSizing", true);

                stage = IsChinese() ? "启用 Child Session 连接" : "enabling the Child Session connection";
                object enabled = true;
                ((IMsRdpExtendedSettings)client).SetProperty("ConnectToChildSession", ref enabled);

                stage = IsChinese() ? "连接 Windows 子会话" : "connecting to the Windows child session";
                InvokeComMethod(client, "Connect");
            }
            catch (Exception exception)
            {
                throw new InvalidOperationException(
                    (IsChinese() ? "桌面分身在" : "Desktop Clone failed while ") +
                    stage + (IsChinese() ? "时失败：" : ": ") + exception.Message,
                    exception);
            }
        }

        internal void Disconnect()
        {
            if (!IsHandleCreated)
            {
                return;
            }

            var connected = Connected;
            if (connected)
            {
                InvokeComMethod(GetOcx(), "Disconnect");
            }
        }

        private static object GetComProperty(object target, string name)
        {
            return target.GetType().InvokeMember(
                name,
                BindingFlags.GetProperty,
                null,
                target,
                null,
                CultureInfo.InvariantCulture);
        }

        private static void SetComProperty(object target, string name, object value)
        {
            target.GetType().InvokeMember(
                name,
                BindingFlags.SetProperty,
                null,
                target,
                new[] { value },
                CultureInfo.InvariantCulture);
        }

        private static void InvokeComMethod(object target, string name)
        {
            target.GetType().InvokeMember(
                name,
                BindingFlags.InvokeMethod,
                null,
                target,
                null,
                CultureInfo.InvariantCulture);
        }

        private static int GetConfiguredRdpPort()
        {
            using (var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
                @"SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp"))
            {
                var port = key == null ? null : key.GetValue("PortNumber");
                if (port is int && (int)port > 0 && (int)port <= ushort.MaxValue)
                {
                    return (int)port;
                }
            }

            return 3389;
        }

        [ComImport]
        [Guid("302D8188-0052-4807-806A-362B628F9AC5")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMsRdpExtendedSettings
        {
            void SetProperty(
                [In, MarshalAs(UnmanagedType.BStr)] string propertyName,
                [In, MarshalAs(UnmanagedType.Struct)] ref object value);

            [return: MarshalAs(UnmanagedType.Struct)]
            object GetProperty([In, MarshalAs(UnmanagedType.BStr)] string propertyName);
        }
    }
}
