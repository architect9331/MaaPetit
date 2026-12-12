using System;
using System.Globalization;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Windows.Forms;

namespace MaaPetit.DesktopCloneHost
{
    /// <summary>
    /// Windows 自带的 RDP ActiveX 控件，连接到未公开的 Child Session。
    /// </summary>
    internal sealed class RdpClient : AxHost
    {
        private const string RdpClientClsid = "A0C63C30-F08D-4AB4-907C-34905D770C7D";
        private ConnectionPointCookie _eventCookie;
        private RdpEventSink _eventSink;
        private bool _connectionAttemptInProgress;

        internal RdpClient()
            : base(RdpClientClsid)
        {
            Dock = DockStyle.Fill;
        }

        /// <summary>
        /// RDP 在登录、桌面和用户配置完成后触发，主程序只应在此事件后启动。
        /// </summary>
        internal event EventHandler LoginCompleted;

        /// <summary>
        /// RDP 登录或连接失败时触发。
        /// </summary>
        internal event EventHandler<string> ConnectionFailed;

        /// <summary>
        /// RDP 控件当前连接状态。
        /// </summary>
        internal int ConnectedState
        {
            get
            {
                if (!IsHandleCreated)
                {
                    return 0;
                }

                return Convert.ToInt32(
                    GetComProperty(GetRequiredOcx(), "Connected"),
                    CultureInfo.InvariantCulture);
            }
        }

        /// <summary>
        /// 建立到本机 Child Session 的 RDP 连接。
        /// </summary>
        internal void ConnectToChildSession()
        {
            if (ConnectedState != 0)
            {
                return;
            }

            var client = GetRequiredOcx();
            SetComProperty(client, "Server", "localhost");
            SetComProperty(client, "DesktopWidth", 1920);
            SetComProperty(client, "DesktopHeight", 1080);
            SetComProperty(client, "ColorDepth", 32);
            SetComProperty(client, "ConnectingText", "正在创建 MaaPetit 桌面分身...");
            SetComProperty(client, "DisconnectedText", "MaaPetit 桌面分身已断开");

            var advancedSettings = GetComProperty(client, "AdvancedSettings7");
            if (advancedSettings == null)
            {
                throw new COMException("RDP ActiveX 未返回 AdvancedSettings7。");
            }

            SetComProperty(advancedSettings, "RDPPort", ChildSessionNative.GetConfiguredRdpPort());
            SetComProperty(advancedSettings, "EnableCredSspSupport", true);
            SetComProperty(advancedSettings, "SmartSizing", true);
            SetComProperty(advancedSettings, "EnableWindowsKey", 1);

            object enabled = true;
            var extendedSettings = (IMsRdpExtendedSettings)client;
            extendedSettings.set_Property("ConnectToChildSession", ref enabled);

            _connectionAttemptInProgress = true;
            InvokeComMethod(client, "Connect");
        }

        /// <summary>
        /// 断开当前 RDP 显示连接，不主动注销 Child Session。
        /// </summary>
        internal void DisconnectSession()
        {
            if (!IsHandleCreated || ConnectedState == 0)
            {
                return;
            }

            InvokeComMethod(GetRequiredOcx(), "Disconnect");
        }

        protected override void CreateSink()
        {
            base.CreateSink();
            _eventSink = new RdpEventSink(this);
            _eventCookie = new ConnectionPointCookie(
                GetRequiredOcx(),
                _eventSink,
                typeof(IMsTscAxEvents));
        }

        protected override void DetachSink()
        {
            try
            {
                if (_eventCookie != null)
                {
                    _eventCookie.Disconnect();
                    _eventCookie = null;
                }

                _eventSink = null;
            }
            finally
            {
                base.DetachSink();
            }
        }

        private void HandleLoginComplete()
        {
            _connectionAttemptInProgress = false;
            var handler = LoginCompleted;
            if (handler != null)
            {
                BeginInvokeSafely(() => handler(this, EventArgs.Empty));
            }
        }

        private void HandleDisconnected(int reason)
        {
            if (_connectionAttemptInProgress)
            {
                _connectionAttemptInProgress = false;
                var handler = ConnectionFailed;
                if (handler != null)
                {
                    BeginInvokeSafely(
                        () => handler(this, "RDP 连接失败，断开原因代码：" + reason));
                }
            }
        }

        private void HandleConnectionError(string message)
        {
            _connectionAttemptInProgress = false;
            var handler = ConnectionFailed;
            if (handler != null)
            {
                BeginInvokeSafely(() => handler(this, message));
            }
        }

        private void BeginInvokeSafely(Action action)
        {
            try
            {
                if (IsHandleCreated && !IsDisposed && !Disposing)
                {
                    BeginInvoke(action);
                }
            }
            catch (InvalidOperationException)
            {
                // 窗口正在关闭时忽略迟到的 RDP 事件。
            }
        }

        private object GetRequiredOcx()
        {
            var client = GetOcx();
            if (client == null)
            {
                throw new InvalidOperationException("RDP ActiveX 控件尚未初始化。");
            }

            return client;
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

        [ComImport]
        [Guid("302D8188-0052-4807-806A-362B628F9AC5")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMsRdpExtendedSettings
        {
            void set_Property(
                [In, MarshalAs(UnmanagedType.BStr)] string propertyName,
                [In, MarshalAs(UnmanagedType.Struct)] ref object value);

            [return: MarshalAs(UnmanagedType.Struct)]
            object get_Property([In, MarshalAs(UnmanagedType.BStr)] string propertyName);
        }

        [ComImport]
        [Guid("336D5562-EFA8-482E-8CB3-C5C0FC7A7DB6")]
        [InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
        [TypeLibType(TypeLibTypeFlags.FDispatchable)]
        private interface IMsTscAxEvents
        {
            [DispId(1)]
            void OnConnecting();

            [DispId(2)]
            void OnConnected();

            [DispId(3)]
            void OnLoginComplete();

            [DispId(4)]
            void OnDisconnected([In] int disconnectReason);

            [DispId(5)]
            void OnEnterFullScreenMode();

            [DispId(6)]
            void OnLeaveFullScreenMode();

            [DispId(7)]
            void OnChannelReceivedData(
                [In, MarshalAs(UnmanagedType.BStr)] string channelName,
                [In, MarshalAs(UnmanagedType.BStr)] string data);

            [DispId(8)]
            void OnRequestGoFullScreen();

            [DispId(9)]
            void OnRequestLeaveFullScreen();

            [DispId(10)]
            void OnFatalError([In] int errorCode);

            [DispId(11)]
            void OnWarning([In] int warningCode);

            [DispId(12)]
            void OnRemoteDesktopSizeChange([In] int width, [In] int height);

            [DispId(13)]
            void OnIdleTimeoutNotification();

            [DispId(14)]
            void OnRequestContainerMinimize();

            [DispId(15)]
            void OnConfirmClose([Out] out bool allowClose);

            [DispId(16)]
            void OnReceivedTSPublicKey(
                [In, MarshalAs(UnmanagedType.BStr)] string publicKey,
                [Out] out bool continueLogon);

            [DispId(17)]
            void OnAutoReconnecting(
                [In] int disconnectReason,
                [In] int attemptCount,
                [Out] out AutoReconnectContinueState continueStatus);

            [DispId(18)]
            void OnAuthenticationWarningDisplayed();

            [DispId(19)]
            void OnAuthenticationWarningDismissed();

            [DispId(20)]
            void OnRemoteProgramResult(
                [In, MarshalAs(UnmanagedType.BStr)] string remoteProgram,
                [In] RemoteProgramResult error,
                [In] bool isExecutable);

            [DispId(21)]
            void OnRemoteProgramDisplayed(
                [In] bool displayed,
                [In] uint displayInformation);

            [DispId(29)]
            void OnRemoteWindowDisplayed(
                [In] bool displayed,
                [In] ref RemotableHandle windowHandle,
                [In] RemoteWindowDisplayedAttribute windowAttribute);

            [DispId(22)]
            void OnLogonError([In] int errorCode);

            [DispId(23)]
            void OnFocusReleased([In] int direction);

            [DispId(24)]
            void OnUserNameAcquired([In, MarshalAs(UnmanagedType.BStr)] string userName);

            [DispId(26)]
            void OnMouseInputModeChanged([In] bool isRelativeMouseMode);

            [DispId(28)]
            void OnServiceMessageReceived([In, MarshalAs(UnmanagedType.BStr)] string serviceMessage);

            [DispId(30)]
            void OnConnectionBarPullDown();

            [DispId(32)]
            void OnNetworkStatusChanged(
                [In] uint qualityLevel,
                [In] int bandwidth,
                [In] int roundTripTime);

            [DispId(35)]
            void OnDevicesButtonPressed();

            [DispId(33)]
            void OnAutoReconnected();

            [DispId(34)]
            void OnAutoReconnecting2(
                [In] int disconnectReason,
                [In] bool networkAvailable,
                [In] int attemptCount,
                [In] int maxAttemptCount);
        }

        [ComVisible(true)]
        [ClassInterface(ClassInterfaceType.None)]
        private sealed class RdpEventSink : IMsTscAxEvents
        {
            private readonly RdpClient _owner;

            internal RdpEventSink(RdpClient owner)
            {
                _owner = owner;
            }

            public void OnConnecting()
            {
            }

            public void OnConnected()
            {
            }

            public void OnLoginComplete()
            {
                _owner.HandleLoginComplete();
            }

            public void OnDisconnected(int disconnectReason)
            {
                _owner.HandleDisconnected(disconnectReason);
            }

            public void OnEnterFullScreenMode()
            {
            }

            public void OnLeaveFullScreenMode()
            {
            }

            public void OnChannelReceivedData(string channelName, string data)
            {
            }

            public void OnRequestGoFullScreen()
            {
            }

            public void OnRequestLeaveFullScreen()
            {
            }

            public void OnFatalError(int errorCode)
            {
                _owner.HandleConnectionError("RDP 客户端发生致命错误：" + errorCode);
            }

            public void OnWarning(int warningCode)
            {
            }

            public void OnRemoteDesktopSizeChange(int width, int height)
            {
            }

            public void OnIdleTimeoutNotification()
            {
            }

            public void OnRequestContainerMinimize()
            {
            }

            public void OnConfirmClose(out bool allowClose)
            {
                allowClose = true;
            }

            public void OnReceivedTSPublicKey(string publicKey, out bool continueLogon)
            {
                continueLogon = true;
            }

            public void OnAutoReconnecting(
                int disconnectReason,
                int attemptCount,
                out AutoReconnectContinueState continueStatus)
            {
                continueStatus = AutoReconnectContinueState.Automatic;
            }

            public void OnRemoteProgramResult(
                string remoteProgram,
                RemoteProgramResult error,
                bool isExecutable)
            {
            }

            public void OnRemoteProgramDisplayed(bool displayed, uint displayInformation)
            {
            }

            public void OnRemoteWindowDisplayed(
                bool displayed,
                ref RemotableHandle windowHandle,
                RemoteWindowDisplayedAttribute windowAttribute)
            {
            }

            public void OnAuthenticationWarningDisplayed()
            {
            }

            public void OnAuthenticationWarningDismissed()
            {
            }

            public void OnLogonError(int errorCode)
            {
                _owner.HandleConnectionError("RDP 登录失败，错误代码：" + errorCode);
            }

            public void OnFocusReleased(int direction)
            {
            }

            public void OnUserNameAcquired(string userName)
            {
            }

            public void OnMouseInputModeChanged(bool isRelativeMouseMode)
            {
            }

            public void OnServiceMessageReceived(string serviceMessage)
            {
            }

            public void OnConnectionBarPullDown()
            {
            }

            public void OnNetworkStatusChanged(
                uint qualityLevel,
                int bandwidth,
                int roundTripTime)
            {
            }

            public void OnDevicesButtonPressed()
            {
            }

            public void OnAutoReconnected()
            {
                _owner.HandleLoginComplete();
            }

            public void OnAutoReconnecting2(
                int disconnectReason,
                bool networkAvailable,
                int attemptCount,
                int maxAttemptCount)
            {
            }
        }

        private enum AutoReconnectContinueState
        {
            Automatic,
            Stop,
            Manual
        }

        private enum RemoteProgramResult
        {
            Ok,
            Locked,
            ProtocolError,
            NotInWhitelist,
            NetworkPathDenied,
            FileNotFound,
            Failure,
            HookNotLoaded
        }

        private enum RemoteWindowDisplayedAttribute
        {
            None,
            WindowDisplayed,
            ShellIconDisplayed
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RemotableHandle
        {
            internal int Context;
            internal RemotableHandleUnion Value;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct RemotableHandleUnion
        {
            [FieldOffset(0)]
            internal int InProcessHandle;

            [FieldOffset(0)]
            internal int RemoteHandle;
        }
    }
}
