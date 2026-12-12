using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MaaPetit.DesktopCloneHost
{
    /// <summary>
    /// 桌面分身控制窗口。RDP 登录完成后，通过临时管理员任务启动 MaaPetit。
    /// </summary>
    internal sealed class DesktopCloneForm : Form
    {
        private readonly string _executablePath;
        private readonly RdpClient _rdpClient;
        private readonly Label _statusLabel;
        private readonly Button _runButton;
        private readonly Button _launchProgramButton;
        private readonly System.Windows.Forms.Timer _statusTimer;
        private readonly DateTime _connectStartedAt = DateTime.UtcNow;
        private uint? _childSessionId;
        private bool _rdpLoginCompleted;
        private bool _launching;
        private bool _closing;

        internal DesktopCloneForm(string executablePath)
        {
            _executablePath = executablePath;
            Text = "MaaPetit 桌面分身";
            FormBorderStyle = FormBorderStyle.Sizable;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1280, 720);
            MinimumSize = new Size(800, 480);
            BackColor = Color.Black;

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch (ArgumentException)
            {
                // 辅助程序图标缺失不影响桌面分身启动。
            }

            var toolbar = new TableLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                BackColor = Color.FromArgb(28, 28, 28),
                Padding = new Padding(8),
                ColumnCount = 3,
                RowCount = 1
            };
            toolbar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            toolbar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            toolbar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            toolbar.RowStyles.Add(new RowStyle(SizeType.Absolute, 36F));

            _runButton = CreateToolbarButton("启动 MaaPetit");
            _runButton.Click += OnRunMaaPetitClicked;
            _launchProgramButton = CreateToolbarButton("以管理员权限启动程序…");
            _launchProgramButton.Click += OnLaunchProgramClicked;

            _statusLabel = new Label
            {
                Dock = DockStyle.Fill,
                AutoEllipsis = true,
                ForeColor = Color.White,
                TextAlign = ContentAlignment.MiddleLeft,
                Padding = new Padding(12, 0, 0, 0),
                Text = "正在准备 Windows 桌面分身…"
            };

            toolbar.Controls.Add(_runButton, 0, 0);
            toolbar.Controls.Add(_launchProgramButton, 1, 0);
            toolbar.Controls.Add(_statusLabel, 2, 0);

            _rdpClient = new RdpClient();
            _rdpClient.LoginCompleted += OnRdpLoginCompleted;
            _rdpClient.ConnectionFailed += OnRdpConnectionFailed;

            Controls.Add(_rdpClient);
            Controls.Add(toolbar);

            _statusTimer = new System.Windows.Forms.Timer { Interval = 500 };
            _statusTimer.Tick += OnStatusTimerTick;
            Load += OnFormLoaded;
            FormClosing += OnFormClosing;
        }

        private static Button CreateToolbarButton(string text)
        {
            return new Button
            {
                AutoSize = true,
                Height = 32,
                Margin = new Padding(0, 0, 8, 0),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(52, 52, 52),
                ForeColor = Color.White,
                Text = text
            };
        }

        private void OnFormLoaded(object sender, EventArgs e)
        {
            try
            {
                _rdpClient.ConnectToChildSession();
                _statusTimer.Start();
                UpdateStatus("正在连接 Windows Child Session…");
            }
            catch (Exception exception)
            {
                ShowLaunchError("连接桌面分身失败", exception);
            }
        }

        private void OnRdpLoginCompleted(object sender, EventArgs e)
        {
            if (_rdpLoginCompleted)
            {
                return;
            }

            _rdpLoginCompleted = true;
            _childSessionId = ChildSessionNative.TryGetChildSessionId();
            _statusTimer.Stop();
            UpdateStatus("RDP 登录完成，请点击左上角“启动 MaaPetit”。");
        }

        private void OnRdpConnectionFailed(object sender, string message)
        {
            _statusTimer.Stop();
            UpdateStatus(message, true);
        }

        private void OnStatusTimerTick(object sender, EventArgs e)
        {
            if (_closing)
            {
                return;
            }

            if (!_rdpLoginCompleted)
            {
                if (DateTime.UtcNow - _connectStartedAt > TimeSpan.FromSeconds(60))
                {
                    _statusTimer.Stop();
                    UpdateStatus(
                        "RDP 连接或登录超时。请检查 Windows Child Session 与远程桌面服务。",
                        true);
                }

                return;
            }

            _childSessionId = ChildSessionNative.TryGetChildSessionId();
        }

        private void OnRunMaaPetitClicked(object sender, EventArgs e)
        {
            if (_launching || _closing)
            {
                return;
            }

            var sessionId = ChildSessionNative.TryGetChildSessionId();
            if (!sessionId.HasValue)
            {
                UpdateStatus("桌面分身会话尚未就绪，暂时不能启动 MaaPetit。", true);
                return;
            }

            _childSessionId = sessionId;
            LaunchProgram(
                sessionId.Value,
                _executablePath,
                "--desktop-clone",
                "正在重新启动 MaaPetit…");
        }

        private void OnLaunchProgramClicked(object sender, EventArgs e)
        {
            if (_launching || _closing)
            {
                return;
            }

            var sessionId = ChildSessionNative.TryGetChildSessionId();
            if (!sessionId.HasValue)
            {
                UpdateStatus("桌面分身会话尚未就绪，暂时不能启动程序。", true);
                return;
            }

            using (var dialog = new OpenFileDialog
            {
                Title = "选择要在桌面分身中以管理员权限启动的程序",
                Filter = "Windows 程序 (*.exe)|*.exe",
                CheckFileExists = true,
                CheckPathExists = true,
                DereferenceLinks = true,
                Multiselect = false
            })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK)
                {
                    return;
                }

                LaunchProgram(
                    sessionId.Value,
                    dialog.FileName,
                    string.Empty,
                    "正在以管理员权限启动 " + Path.GetFileName(dialog.FileName) + "…");
            }
        }

        private void LaunchProgram(
            uint sessionId,
            string executablePath,
            string arguments,
            string statusText)
        {
            _launching = true;
            _runButton.Enabled = false;
            _launchProgramButton.Enabled = false;
            UpdateStatus(statusText);

            Task.Run(() =>
            {
                try
                {
                    ProcessLauncher.LaunchElevated(
                        sessionId,
                        executablePath,
                        arguments,
                        Path.GetDirectoryName(executablePath) ?? AppContext.BaseDirectory);
                    UpdateStatus(
                        "已在桌面分身中以管理员权限启动 " + Path.GetFileName(executablePath) + "。");
                }
                catch (Exception exception)
                {
                    ShowLaunchError("启动程序失败", exception);
                }
                finally
                {
                    _launching = false;
                    BeginInvokeSafely(() =>
                    {
                        _runButton.Enabled = true;
                        _launchProgramButton.Enabled = true;
                    });
                }
            });
        }

        private void UpdateStatus(string text, bool isError = false)
        {
            BeginInvokeSafely(() =>
            {
                _statusLabel.Text = text;
                _statusLabel.ForeColor = isError ? Color.FromArgb(255, 120, 120) : Color.White;
            });
        }

        private void BeginInvokeSafely(Action action)
        {
            if (_closing || IsDisposed || Disposing || !IsHandleCreated)
            {
                return;
            }

            try
            {
                if (InvokeRequired)
                {
                    BeginInvoke(action);
                }
                else
                {
                    action();
                }
            }
            catch (InvalidOperationException)
            {
                // 窗口正在关闭时忽略后台任务的状态更新。
            }
        }

        private void ShowLaunchError(string title, Exception exception)
        {
            var details = exception.GetBaseException().Message;
            Trace.WriteLine(title + "：" + exception);
            UpdateStatus(title + "：" + details, true);
        }

        private bool ConfirmCloseWithoutLogoff(string detail)
        {
            return MessageBox.Show(
                this,
                detail + Environment.NewLine + "仍要关闭窗口吗？子会话可能继续运行。",
                "MaaPetit 桌面分身",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning) == DialogResult.Yes;
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (_closing)
            {
                return;
            }

            _closing = true;
            _statusTimer.Stop();

            try
            {
                _rdpClient.DisconnectSession();
            }
            catch (Exception exception)
                when (exception is COMException || exception is TargetInvocationException)
            {
                Trace.WriteLine("断开 RDP 时发生异常：" + exception);
            }

            try
            {
                ChildSessionNative.TerminateChildSession(_childSessionId, wait: true);
            }
            catch (Exception exception)
                when (exception is Win32Exception || exception is InvalidOperationException)
            {
                if (!ConfirmCloseWithoutLogoff(
                    "注销桌面分身会话失败：" + exception.GetBaseException().Message))
                {
                    _closing = false;
                    e.Cancel = true;
                }
            }
        }

    }
}
