/**
 * 统一日志服务
 * 基于 loglevel 实现，支持模块化日志、日志级别控制、批量缓冲文件日志
 */

import log from 'loglevel';
import { getDebugDir, isTauri as checkTauri } from './paths';

// 日志级别类型
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'silent';

// 根据环境设置默认日志级别（生产环境默认 info，减少高频 debug 日志开销）
const isDev = import.meta.env.DEV;
const defaultLevel: LogLevel = isDev ? 'trace' : 'info';

const FILE_LOG_FLUSH_INTERVAL_MS = 250;
const FILE_LOG_MAX_BUFFERED_LINES = 500;

// 文件日志配置与批量缓冲状态
let logsDir: string | null = null;
let logFileName: string | null = null;
let cachedWriteTextFile:
  | ((path: string, data: string, options?: { append?: boolean }) => Promise<void>)
  | null = null;
let pendingLogLines: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushInFlight = false;

/**
 * 格式化本地日期时间
 * @param format 'date' → YYYY-MM-DD, 'time' → HH:mm:ss, 'datetime' → YYYY-MM-DD HH:mm:ss
 */
function formatLocalDateTime(
  date: Date,
  format: 'date' | 'time' | 'datetime' = 'datetime',
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (format === 'date') return datePart;
  const timePart = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  if (format === 'time') return timePart;
  return `${datePart} ${timePart}`;
}

/** 串行将缓冲区中的日志行批量追加写入磁盘 */
async function flushLogBuffer(): Promise<void> {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (flushInFlight || !logsDir || !logFileName || pendingLogLines.length === 0) return;

  flushInFlight = true;
  const logFile = `${logsDir}/${logFileName}`;
  try {
    if (!cachedWriteTextFile) {
      const fs = await import('@tauri-apps/plugin-fs');
      cachedWriteTextFile = fs.writeTextFile;
    }
    while (pendingLogLines.length > 0) {
      const batch = pendingLogLines;
      pendingLogLines = [];
      await cachedWriteTextFile(logFile, batch.join('\n') + '\n', { append: true });
    }
  } catch {
    // 写入失败时静默处理
  } finally {
    flushInFlight = false;
  }
}

function enqueueLogLine(line: string): void {
  if (!checkTauri()) return;
  if (pendingLogLines.length >= FILE_LOG_MAX_BUFFERED_LINES) {
    pendingLogLines.shift();
  }
  pendingLogLines.push(line);

  if (!logsDir || !logFileName) return;
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushLogBuffer();
    }, FILE_LOG_FLUSH_INTERVAL_MS);
  }
}

/**
 * 初始化文件日志（自动获取数据目录，确定当次启动的日志文件名）
 * 文件名格式：YYYY-MM-DD-<n>.log，同一天内每次启动递增 n
 * 日志文件的清理由 Rust 后端 clear_log_files 命令统一负责
 */
async function initFileLogger(): Promise<void> {
  if (!checkTauri() || logsDir) return;

  try {
    logsDir = await getDebugDir();

    const fs = await import('@tauri-apps/plugin-fs');
    cachedWriteTextFile = fs.writeTextFile;
    if (!(await fs.exists(logsDir))) {
      await fs.mkdir(logsDir, { recursive: true });
    }

    const today = formatLocalDateTime(new Date(), 'date');
    let maxIndex = 0;
    try {
      const entries = await fs.readDir(logsDir);
      const prefix = `${today}-`;
      for (const entry of entries) {
        if (!entry.isFile) continue;
        const name = entry.name ?? '';
        if (!name.startsWith(prefix) || !name.endsWith('.log')) continue;
        const idx = Number.parseInt(name.slice(prefix.length, -'.log'.length), 10);
        if (Number.isFinite(idx) && idx > maxIndex) {
          maxIndex = idx;
        }
      }
    } catch {
      // ignore scan failures
    }

    logFileName = `${today}-${maxIndex + 1}.log`;
    console.log('[Logger] File logger initialized, logs dir:', logsDir);
    if (pendingLogLines.length > 0) {
      void flushLogBuffer();
    }
  } catch (err) {
    console.warn('[Logger] Failed to initialize file logger:', err);
    logsDir = null;
    pendingLogLines = [];
  }
}

// 模块加载时立即初始化文件日志并注册页面退出前的 flush
if (checkTauri()) {
  void initFileLogger();
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => {
      void flushLogBuffer();
    });
  }
}

// 配置根日志器
log.setLevel(defaultLevel);

// JSON.stringify(Error) 只会得到 {}，循环引用/BigInt 也会抛错，这里统一安全格式化
function formatLogArg(arg: unknown): string {
  if (arg instanceof Error) return arg.message;
  if (typeof arg === 'object' && arg !== null) {
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  }
  return String(arg);
}

// 日志前缀格式化（带时间戳和模块名）+ 批量缓冲文件日志
const originalFactory = log.methodFactory;

log.methodFactory = function (methodName, logLevel, loggerName) {
  const rawMethod = originalFactory(methodName, logLevel, loggerName);

  return function (...args: unknown[]) {
    const now = new Date();
    const timestamp = formatLocalDateTime(now, 'time');
    const prefix = loggerName ? `[${timestamp}][${String(loggerName)}]` : `[${timestamp}]`;
    rawMethod(prefix, ...args);

    if (checkTauri()) {
      const fullTimestamp = formatLocalDateTime(now);
      const level = methodName.toUpperCase().padEnd(5);
      const module = loggerName ? `[${String(loggerName)}]` : '';
      const message = args.map(formatLogArg).join(' ');
      enqueueLogLine(`${fullTimestamp} ${level} ${module} ${message}`);
    }
  };
};

// 重新应用配置以激活自定义 factory
log.setLevel(log.getLevel());

/**
 * 创建模块专用日志器
 * @param moduleName 模块名称
 * @param level 可选的日志级别（默认继承根日志器级别）
 */
export function createLogger(moduleName: string, level?: LogLevel) {
  const logger = log.getLogger(moduleName);

  // 应用自定义格式 + 批量缓冲文件日志
  logger.methodFactory = function (methodName, logLevel, loggerName) {
    const rawMethod = originalFactory(methodName, logLevel, loggerName);

    return function (...args: unknown[]) {
      const now = new Date();
      const timestamp = formatLocalDateTime(now, 'time');
      const prefix = `[${timestamp}][${String(loggerName)}]`;
      rawMethod(prefix, ...args);

      if (checkTauri()) {
        const fullTimestamp = formatLocalDateTime(now);
        const level = methodName.toUpperCase().padEnd(5);
        const module = loggerName ? `[${String(loggerName)}]` : '';
        const message = args.map(formatLogArg).join(' ');
        enqueueLogLine(`${fullTimestamp} ${level} ${module} ${message}`);
      }
    };
  };

  logger.setLevel(level ?? log.getLevel());
  return logger;
}

export function getCurrentLogFileName(): string | null {
  return logFileName;
}

// 预创建常用模块的日志器
export const loggers = {
  maa: createLogger('MAA'),
  config: createLogger('Config'),
  device: createLogger('Device'),
  task: createLogger('Task'),
  ui: createLogger('UI'),
  app: createLogger('App'),
  telemetry: createLogger('Telemetry'),
};

// 默认导出根日志器
export default log;
