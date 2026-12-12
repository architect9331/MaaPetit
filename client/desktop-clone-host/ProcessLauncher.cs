using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;

namespace MaaPetit.DesktopCloneHost
{
    /// <summary>
    /// 在指定 Windows Child Session 中以最高权限启动程序。
    /// </summary>
    internal static class ProcessLauncher
    {
        private const int TaskActionExecute = 0;
        private const int TaskCreate = 2;
        private const int TaskLogonInteractiveToken = 3;
        private const int TaskRunLevelHighest = 1;
        private const int TaskRunUseSessionId = 4;

        /// <summary>
        /// 使用临时任务计划程序任务启动程序，启动后立即删除任务。
        /// </summary>
        internal static void LaunchElevated(
            uint childSessionId,
            string executablePath,
            string arguments,
            string workingDirectory)
        {
            var fullPath = ValidateExecutablePath(executablePath);
            var actualChildSessionId = ChildSessionNative.TryGetChildSessionId();
            if (actualChildSessionId != childSessionId)
            {
                throw new InvalidOperationException(
                    "目标桌面分身会话已发生变化。请求会话为 " +
                    childSessionId.ToString(CultureInfo.InvariantCulture) +
                    "，当前会话为 " +
                    (actualChildSessionId.HasValue
                        ? actualChildSessionId.Value.ToString(CultureInfo.InvariantCulture)
                        : "无") +
                    "。");
            }

            var schedulerType = Type.GetTypeFromProgID("Schedule.Service");
            if (schedulerType == null)
            {
                throw new InvalidOperationException("当前 Windows 未提供任务计划程序 COM 服务。");
            }

            var taskName = "MaaPetit-DesktopClone-ElevatedLaunch-" + Guid.NewGuid().ToString("N");
            string accountName;
            using (var identity = WindowsIdentity.GetCurrent())
            {
                accountName = identity.Name;
            }

            object schedulerObject = null;
            object rootFolderObject = null;
            object taskDefinitionObject = null;
            object actionObject = null;
            object registeredTaskObject = null;
            object runningTaskObject = null;
            var taskRegistered = false;
            var stage = "连接任务计划程序";

            try
            {
                schedulerObject = Activator.CreateInstance(schedulerType);
                dynamic scheduler = schedulerObject;
                scheduler.Connect();

                stage = "创建临时启动任务";
                rootFolderObject = scheduler.GetFolder("\\");
                dynamic rootFolder = rootFolderObject;
                taskDefinitionObject = scheduler.NewTask(0);
                dynamic taskDefinition = taskDefinitionObject;

                taskDefinition.RegistrationInfo.Author = "MaaPetit";
                taskDefinition.RegistrationInfo.Description =
                    "临时启动 " + Path.GetFileName(fullPath) +
                    " 到 Windows Child Session " +
                    childSessionId.ToString(CultureInfo.InvariantCulture);
                taskDefinition.Settings.Enabled = true;
                taskDefinition.Settings.Hidden = true;
                taskDefinition.Settings.AllowDemandStart = true;
                taskDefinition.Settings.DisallowStartIfOnBatteries = false;
                taskDefinition.Settings.StopIfGoingOnBatteries = false;
                taskDefinition.Settings.ExecutionTimeLimit = "PT0S";
                taskDefinition.Principal.UserId = accountName;
                taskDefinition.Principal.LogonType = TaskLogonInteractiveToken;
                taskDefinition.Principal.RunLevel = TaskRunLevelHighest;

                actionObject = taskDefinition.Actions.Create(TaskActionExecute);
                dynamic action = actionObject;
                action.Path = fullPath;
                action.Arguments = arguments ?? string.Empty;
                action.WorkingDirectory = string.IsNullOrWhiteSpace(workingDirectory)
                    ? Path.GetDirectoryName(fullPath) ?? AppContext.BaseDirectory
                    : Path.GetFullPath(workingDirectory);

                stage = "注册临时启动任务";
                registeredTaskObject = rootFolder.RegisterTaskDefinition(
                    taskName,
                    taskDefinition,
                    TaskCreate,
                    accountName,
                    null,
                    TaskLogonInteractiveToken,
                    null);
                taskRegistered = true;

                stage = "在桌面分身中启动程序";
                dynamic registeredTask = registeredTaskObject;
                runningTaskObject = registeredTask.RunEx(
                    null,
                    TaskRunUseSessionId,
                    checked((int)childSessionId),
                    null);
                if (runningTaskObject == null)
                {
                    throw new InvalidOperationException("任务计划程序没有返回运行实例。");
                }
            }
            catch (Exception exception)
            {
                throw new InvalidOperationException(
                    "在桌面分身的" + stage + "阶段启动程序失败：" +
                    DescribeException(exception),
                    exception);
            }
            finally
            {
                if (taskRegistered && rootFolderObject != null)
                {
                    try
                    {
                        dynamic rootFolder = rootFolderObject;
                        rootFolder.DeleteTask(taskName, 0);
                    }
                    catch (COMException)
                    {
                        // 程序已经请求启动，临时任务清理失败不应中断主流程。
                    }
                }

                ReleaseComObject(runningTaskObject);
                ReleaseComObject(registeredTaskObject);
                ReleaseComObject(actionObject);
                ReleaseComObject(taskDefinitionObject);
                ReleaseComObject(rootFolderObject);
                ReleaseComObject(schedulerObject);
            }
        }

        private static string ValidateExecutablePath(string executablePath)
        {
            var fullPath = Path.GetFullPath(executablePath);
            if (!File.Exists(fullPath))
            {
                throw new FileNotFoundException("要启动的程序不存在。", fullPath);
            }

            if (!string.Equals(Path.GetExtension(fullPath), ".exe", StringComparison.OrdinalIgnoreCase))
            {
                throw new ArgumentException("当前只允许启动 .exe 程序。", nameof(executablePath));
            }

            return fullPath;
        }

        private static string DescribeException(Exception exception)
        {
            var details = string.Empty;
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
                    "): " +
                    exception.Message;
                exception = exception.InnerException;
            }

            return details;
        }

        private static void ReleaseComObject(object value)
        {
            if (value != null && Marshal.IsComObject(value))
            {
                Marshal.FinalReleaseComObject(value);
            }
        }
    }

}
