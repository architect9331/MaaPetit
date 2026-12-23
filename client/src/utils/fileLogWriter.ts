/**
 * 串行批量文件日志写入器。
 *
 * 设计要点：
 * - 单飞（同一时间至多一个 `writeTextFile` 在途）+ 批量合并，降低 IPC / syscall 次数；
 * - 初始化预热队列，初始化完成前产生的日志不会丢失；
 * - 有界队列 + 严重级别优先淘汰，高频日志下保护 warn / error；
 * - 瞬时错误有限指数退避重试，永久错误立即降级为“仅控制台”；
 * - 诊断输出走注入回调（默认模块加载时捕获的原生 `console.warn`），严禁回流日志队列；
 * - `flush()` 带超时保护，退出/重启/导出流程不会被磁盘阻塞。
 *
 * 本模块刻意不导入 `logger.ts` / `loglevel`，避免写入失败时形成递归。
 */

import { formatLocalDateTime } from './logFormatter';

export type FileLogSeverity = 'trace' | 'debug' | 'info' | 'warn' | 'error';
export type FileLoggerState = 'disabled' | 'idle' | 'initializing' | 'ready' | 'degraded';
export type FileLogPhase = 'init' | 'append' | 'flush';
export type WriteErrorKind = 'transient' | 'permanent';

export interface FileLogDiagnostic {
  phase: FileLogPhase;
  kind: WriteErrorKind;
  message: string;
  attempt?: number;
  error: unknown;
}

export interface FileLoggerStatus {
  state: FileLoggerState;
  logsDir: string | null;
  logFileName: string | null;
  queuedCount: number;
  droppedCount: number;
  writtenLines: number;
  writtenBatches: number;
  retryCount: number;
  lastDiagnostic: FileLogDiagnostic | null;
}

export interface FlushFileLogsResult {
  flushed: boolean;
  timedOut: boolean;
  remaining: number;
  state: FileLoggerState;
}

export interface FileLogContentAnchor {
  filename: string;
  bytes: number;
  sha256: string;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

/** 轻量流式 SHA-256（仅驻留进程内存，用于逐批追加日志后计算文件写入锚点）。 */
export class IncrementalSha256 {
  private state = new Uint32Array(SHA256_INIT);
  private block = new Uint8Array(64);
  private blockLen = 0;
  private totalBytes = 0;

  reset(): void {
    this.state.set(SHA256_INIT);
    this.blockLen = 0;
    this.totalBytes = 0;
  }

  update(data: Uint8Array): void {
    this.totalBytes += data.byteLength;
    let offset = 0;
    if (this.blockLen > 0) {
      const take = Math.min(64 - this.blockLen, data.byteLength);
      this.block.set(data.subarray(0, take), this.blockLen);
      this.blockLen += take;
      offset += take;
      if (this.blockLen === 64) {
        IncrementalSha256.compress(this.state, this.block, 0);
        this.blockLen = 0;
      }
    }
    while (offset + 64 <= data.byteLength) {
      IncrementalSha256.compress(this.state, data, offset);
      offset += 64;
    }
    if (offset < data.byteLength) {
      this.block.set(data.subarray(offset), 0);
      this.blockLen = data.byteLength - offset;
    }
  }

  /** 无副作用快照：不破坏当前增量状态，后续可继续 append。 */
  digestHex(): string {
    const stateCopy = new Uint32Array(this.state);
    const padLen = this.blockLen < 56 ? 64 : 128;
    const pad = new Uint8Array(padLen);
    pad.set(this.block.subarray(0, this.blockLen), 0);
    pad[this.blockLen] = 0x80;
    const bitLenHi = Math.floor(this.totalBytes / 0x20000000);
    const bitLenLo = (this.totalBytes << 3) >>> 0;
    const view = new DataView(pad.buffer);
    view.setUint32(padLen - 8, bitLenHi, false);
    view.setUint32(padLen - 4, bitLenLo, false);
    for (let off = 0; off < padLen; off += 64) {
      IncrementalSha256.compress(stateCopy, pad, off);
    }
    let hex = '';
    for (let i = 0; i < 8; i += 1) {
      hex += stateCopy[i].toString(16).padStart(8, '0');
    }
    return hex;
  }

  private static compress(state: Uint32Array, buf: Uint8Array, offset: number): void {
    const w = new Uint32Array(64);
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }
}

export interface FileLogFsAdapter {
  getDebugDir(): Promise<string>;
  windowLabel?(): Promise<string>;
  rename?(from: string, to: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readDir(path: string): Promise<Array<{ isFile?: boolean; name?: string }>>;
  writeTextFile(path: string, content: string, options?: { append?: boolean }): Promise<void>;
}

export interface FileLogWriterOptions {
  /** false 时保持 `disabled` 状态，不触碰文件系统（浏览器 / 普通 Node 环境） */
  enabled?: boolean;
  fs?: FileLogFsAdapter;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  maxBatchBytes?: number;
  maxQueueSize?: number;
  maxQueueBytes?: number;
  maxRetries?: number;
  retryBackoffMs?: number[];
  defaultFlushTimeoutMs?: number;
  onDiagnostic?: (diagnostic: FileLogDiagnostic) => void;
}

interface QueueEntry {
  severity: FileLogSeverity;
  line: string;
  bytes: number;
}

interface ResolvedFileLogWriterOptions {
  fs: FileLogFsAdapter | null;
  flushIntervalMs: number;
  maxBatchSize: number;
  maxBatchBytes: number;
  maxQueueSize: number;
  maxQueueBytes: number;
  maxRetries: number;
  retryBackoffMs: number[];
  defaultFlushTimeoutMs: number;
  onDiagnostic: (diagnostic: FileLogDiagnostic) => void;
}

// Keep complete recent batches across an overwrite, without rereading the file over IPC.
const FILE_BYTES = 4 * 1024 * 1024;
const OVERLAP_BYTES = 256 * 1024;
const utf8 = new TextEncoder();

const SEVERITY_WEIGHT: Record<FileLogSeverity, number> = {
  trace: 0,
  debug: 1,
  info: 2,
  warn: 3,
  error: 4,
};

const PERMANENT_ERROR_PATTERNS = [
  'eacces',
  'eperm',
  'erofs',
  'einval',
  'enametoolong',
  'eisdir',
  'enospc',
  'permission denied',
  'access is denied',
  'forbidden path',
  'not allowed',
  'read-only',
  'no space left',
];

const capturedWarn: (...data: unknown[]) => void =
  typeof console !== 'undefined' && typeof console.warn === 'function'
    ? console.warn.bind(console)
    : () => {};

function errorDescription(error: unknown): string {
  const parts: string[] = [];
  try {
    if (error && typeof error === 'object') {
      if ('code' in error && typeof error.code === 'string') parts.push(error.code);
      if ('message' in error && typeof error.message === 'string') parts.push(error.message);
    }
  } catch {
    /* ignore */
  }
  try {
    parts.push(String(error));
  } catch {
    /* ignore */
  }
  return parts.join(' ');
}

/**
 * 分类写入错误：权限 / 只读 / 磁盘满等属于永久错误，重试没有意义。
 * 其余（含未归类的临时异常）按瞬时错误做有限退避重试。
 */
export function classifyWriteError(error: unknown): WriteErrorKind {
  const text = errorDescription(error).toLowerCase();
  return PERMANENT_ERROR_PATTERNS.some((pattern) => text.includes(pattern))
    ? 'permanent'
    : 'transient';
}

function isNotFoundError(error: unknown): boolean {
  return errorDescription(error).toLowerCase().includes('enoent');
}

function errorMessage(error: unknown): string {
  try {
    if (error && typeof error === 'object' && 'message' in error) {
      const message = error.message;
      if (typeof message === 'string' && message) return message;
    }
    return String(error);
  } catch {
    return 'unknown error';
  }
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

export class FileLogWriter {
  private readonly options: ResolvedFileLogWriterOptions;
  private state: FileLoggerState;
  private logsDir: string | null = null;
  private logFileName: string | null = null;

  private readonly queue: QueueEntry[] = [];
  private queueBytes = 0;
  private droppedCount = 0;
  private pendingDroppedNotice = 0;
  private fileBytes = 0;
  private overlapBytes = 0;
  private readonly contentHasher = new IncrementalSha256();
  private anchorValid = true;
  private readonly overlap: Array<{ payload: string; bytes: number }> = [];
  private writtenLines = 0;
  private writtenBatches = 0;
  private retryCount = 0;
  private lastDiagnostic: FileLogDiagnostic | null = null;

  private initPromise: Promise<void> | null = null;
  private activeDrain: Promise<void> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryResolve: (() => void) | null = null;
  private retryAttempt = 0;
  private inFlightLines = 0;
  private flushWaiters = 0;
  private inDiagnostic = false;
  private suspendCount = 0;

  constructor(options: FileLogWriterOptions = {}) {
    this.options = {
      fs: options.fs ?? null,
      flushIntervalMs: positiveInteger(options.flushIntervalMs, 50),
      maxBatchSize: positiveInteger(options.maxBatchSize, 100),
      maxBatchBytes: positiveInteger(options.maxBatchBytes, 64 * 1024),
      maxQueueSize: positiveInteger(options.maxQueueSize, 1000),
      maxQueueBytes: positiveInteger(options.maxQueueBytes, 2 * 1024 * 1024),
      maxRetries:
        typeof options.maxRetries === 'number' && Number.isFinite(options.maxRetries)
          ? Math.max(0, Math.floor(options.maxRetries))
          : 3,
      retryBackoffMs:
        options.retryBackoffMs && options.retryBackoffMs.length > 0
          ? options.retryBackoffMs
          : [100, 300, 900],
      defaultFlushTimeoutMs: positiveInteger(options.defaultFlushTimeoutMs, 1500),
      onDiagnostic:
        options.onDiagnostic ??
        ((diagnostic) => {
          capturedWarn(
            '[Logger] File log write failed:',
            diagnostic.phase,
            diagnostic.kind,
            diagnostic.message,
            diagnostic.error,
          );
        }),
    };
    this.state = options.enabled === false ? 'disabled' : 'idle';
  }

  canAcceptLogs(): boolean {
    return this.state === 'initializing' || this.state === 'ready';
  }

  /**
   * 启动初始化（幂等）。仅 `idle` 状态生效；`disabled` / 已初始化时直接返回。
   */
  startInit(): Promise<void> {
    if (this.state === 'disabled') return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    if (this.state !== 'idle') return Promise.resolve();

    this.state = 'initializing';
    this.initPromise = this.initialize();
    return this.initPromise;
  }

  enqueue(severity: FileLogSeverity, line: string): void {
    if (this.state !== 'initializing' && this.state !== 'ready') return;

    const entry: QueueEntry = { severity, line, bytes: utf8.encode(line).byteLength + 1 };
    const wouldOverflow =
      this.queue.length + 1 > this.options.maxQueueSize ||
      this.queueBytes + entry.bytes > this.options.maxQueueBytes;

    if (wouldOverflow) {
      const lowestExisting = this.lowestQueueWeight();
      if (lowestExisting !== null && lowestExisting > SEVERITY_WEIGHT[severity]) {
        // 队列中全是更高优先级的日志：直接丢弃新日志。
        this.droppedCount += 1;
        this.pendingDroppedNotice += 1;
        return;
      }
    }

    this.queue.push(entry);
    this.queueBytes += entry.bytes;
    this.trimQueue();

    if (this.state === 'ready') this.scheduleDrain();
  }

  getStatus(): FileLoggerStatus {
    return {
      state: this.state,
      logsDir: this.logsDir,
      logFileName: this.logFileName,
      queuedCount: this.queue.length,
      droppedCount: this.droppedCount,
      writtenLines: this.writtenLines,
      writtenBatches: this.writtenBatches,
      retryCount: this.retryCount,
      lastDiagnostic: this.lastDiagnostic,
    };
  }

  /** 返回当前会话已写入日志文件的纯内存锚点（不跨会话落盘）。 */
  getContentAnchor(): FileLogContentAnchor | null {
    if (!this.logFileName || this.fileBytes <= 0 || !this.anchorValid) return null;
    return {
      filename: this.logFileName,
      bytes: this.fileBytes,
      sha256: this.contentHasher.digestHex(),
    };
  }

  /**
   * 立即刷盘，受 `timeoutMs` 保护；任何情况下都不抛错、不挂死退出流程。
   */
  async flush(timeoutMs = this.options.defaultFlushTimeoutMs): Promise<FlushFileLogsResult> {
    this.cancelFlushTimer();

    const initialState = this.state;
    if (this.suspendCount > 0) {
      return {
        flushed: false,
        timedOut: false,
        remaining: this.pendingRemaining(),
        state: initialState,
      };
    }
    if (
      initialState === 'disabled' ||
      initialState === 'degraded' ||
      initialState === 'idle'
    ) {
      return {
        flushed: this.pendingRemaining() === 0,
        timedOut: false,
        remaining: this.pendingRemaining(),
        state: initialState,
      };
    }

    this.flushWaiters += 1;
    // 退出前不长等退避：立即唤醒在途重试。
    this.cancelRetryWait();

    const work = this.runFlush();
    try {
      return await this.raceFlush(work, timeoutMs);
    } finally {
      this.flushWaiters -= 1;
    }
  }

  /** 队列 + 正在写盘的批次，避免超时结果中 remaining 自相矛盾。 */
  private pendingRemaining(): number {
    return this.queue.length + this.inFlightLines;
  }

  private async initialize(): Promise<void> {
    const fs = this.options.fs;
    if (!fs) {
      this.degrade({
        phase: 'init',
        kind: 'permanent',
        message: 'No filesystem adapter configured',
        error: new Error('missing fs adapter'),
      });
      return;
    }

    try {
      const dir = await fs.getDebugDir();
      if (!(await fs.exists(dir))) {
        await fs.mkdir(dir, { recursive: true });
      }

      this.logsDir = dir;
      const label = await fs.windowLabel?.().catch(() => undefined);
      // Known windows have one writer each. Never derive an arbitrary path from a label.
      if (label && ['main', 'debug-overlay', 'fishing-overlay', 'minimap'].includes(label) && fs.rename) {
        const name = `client-${label}.log`;
        const current = `${dir}/${name}`;
        try {
          if (await fs.exists(current)) {
            await fs.rename(current, `${dir}/client-${label}.prev.log`);
          }
          this.logFileName = name;
        } catch {
          // A locked session may contain the only crash trace. Never truncate it.
          this.logFileName = `client-${label}-${Date.now()}.log`;
        }
      } else {
        const today = formatLocalDateTime(new Date(), 'date');
        let maxIndex = 0;
        try {
          const prefix = `${today}-`;
          for (const entry of await fs.readDir(dir)) {
            if (!entry.isFile) continue;
            const name = entry.name ?? '';
            if (!name.startsWith(prefix) || !name.endsWith('.log')) continue;
            const index = Number.parseInt(name.slice(prefix.length, -'.log'.length), 10);
            if (Number.isFinite(index) && index > maxIndex) maxIndex = index;
          }
        } catch {
          // 扫描失败不应阻塞日志：从当日 1 号文件重新开始。
        }

        this.logFileName = `${today}-${maxIndex + 1}.log`;
      }
      this.state = 'ready';

      if (this.queue.length > 0) void this.drain();
    } catch (error) {
      this.degrade({
        phase: 'init',
        kind: classifyWriteError(error),
        message: `File logger init failed: ${errorMessage(error)}`,
        error,
      });
    }
  }

  private lowestQueueWeight(): number | null {
    if (this.queue.length === 0) return null;
    let lowest = Number.POSITIVE_INFINITY;
    for (const entry of this.queue) {
      const weight = SEVERITY_WEIGHT[entry.severity];
      if (weight < lowest) lowest = weight;
    }
    return lowest;
  }

  /** 超出容量时移除“最低优先级且最早入队”的条目。 */
  private trimQueue(): void {
    // 即使单条日志本身超过字节上限也至少保留它，避免把整队（含刚入队的一条）清空。
    while (
      (this.queue.length > this.options.maxQueueSize ||
        this.queueBytes > this.options.maxQueueBytes) &&
      this.queue.length > 1
    ) {
      let evictIndex = -1;
      let evictWeight = Number.POSITIVE_INFINITY;
      for (let index = 0; index < this.queue.length; index += 1) {
        const weight = SEVERITY_WEIGHT[this.queue[index].severity];
        if (weight < evictWeight) {
          evictWeight = weight;
          evictIndex = index;
        }
      }
      if (evictIndex < 0) break;
      const [removed] = this.queue.splice(evictIndex, 1);
      this.queueBytes -= removed.bytes;
      this.droppedCount += 1;
      this.pendingDroppedNotice += 1;
    }
  }

  /** 导出期间暂停刷盘：队列继续积压但不写文件。
   *  返回 true 表示在途 drain 已收尾（可取锚点）；超时返回 false，调用方应放弃锚点。 */
  async suspendFlush(timeoutMs = 1500): Promise<boolean> {
    this.suspendCount += 1;
    this.cancelFlushTimer();
    this.cancelRetryWait();
    const drain = this.activeDrain;
    if (!drain) return true;
    const waitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
    });
    try {
      return await Promise.race([drain.then(() => true, () => true), timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  /** 恢复刷盘并立即排空积压队列。 */
  resumeFlush(): void {
    if (this.suspendCount > 0) this.suspendCount -= 1;
    if (this.suspendCount === 0) this.scheduleDrain();
  }

  private scheduleDrain(): void {
    if (this.suspendCount > 0) return;
    if (this.state !== 'ready' || this.retryTimer !== null || this.activeDrain) return;
    if (this.queue.length === 0) return;

    const batchFull =
      this.queue.length >= this.options.maxBatchSize ||
      this.queueBytes >= this.options.maxBatchBytes;
    if (batchFull) {
      this.cancelFlushTimer();
      void this.drain();
      return;
    }

    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.drain();
    }, this.options.flushIntervalMs);
  }

  private cancelFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private drain(): Promise<void> {
    if (this.suspendCount > 0) return Promise.resolve();
    if (this.activeDrain) return this.activeDrain;

    const tracked = this.runDrain().finally(() => {
      if (this.activeDrain === tracked) this.activeDrain = null;
      if (this.state === 'ready' && this.queue.length > 0 && this.retryTimer === null) {
        this.scheduleDrain();
      }
    });
    this.activeDrain = tracked;
    return tracked;
  }

  private async runDrain(): Promise<void> {
    const fs = this.options.fs;
    if (!fs) return;

    while (this.state === 'ready' && this.queue.length > 0 && this.suspendCount === 0) {
      if (!this.logsDir || !this.logFileName) break;
      const filePath = `${this.logsDir}/${this.logFileName}`;

      const batch: QueueEntry[] = [];
      let batchBytes = 0;
      while (
        this.queue.length > 0 &&
        batch.length < this.options.maxBatchSize &&
        (batch.length === 0 || batchBytes + this.queue[0].bytes <= this.options.maxBatchBytes)
      ) {
        const entry = this.queue.shift();
        if (!entry) break;
        batch.push(entry);
        batchBytes += entry.bytes;
      }
      if (batch.length === 0) break;

      this.queueBytes -= batchBytes;
      this.inFlightLines += batch.length;

      const dropped = this.pendingDroppedNotice;
      const lines: string[] =
        dropped > 0
          ? [
              `${formatLocalDateTime(new Date())} WARN  [Logger] Dropped ${dropped} log entries due to queue backpressure`,
            ]
          : [];
      for (const entry of batch) lines.push(entry.line);

      let ok = false;
      try {
        ok = await this.writeBatch(filePath, `${lines.join('\n')}\n`);
      } finally {
        this.inFlightLines -= batch.length;
      }
      if (!ok) {
        if (this.suspendCount > 0) {
          // 冻结打断：本批放回队首，恢复后按原顺序重写，避免丢日志。
          this.queue.unshift(...batch);
          this.queueBytes += batchBytes;
          if (dropped > 0) this.pendingDroppedNotice += dropped;
        }
        return;
      }

      this.writtenLines += batch.length;
      this.writtenBatches += 1;
      if (dropped > 0) {
        // 写入期间可能又发生背压丢弃，只冲销本批已报告的数量。
        this.pendingDroppedNotice = Math.max(0, this.pendingDroppedNotice - dropped);
      }
      this.retryAttempt = 0;
    }
  }

  private async writeBatch(filePath: string, payload: string): Promise<boolean> {
    const fs = this.options.fs;
    if (!fs) return false;

    const payloadBytes = utf8.encode(payload);
    const bytes = payloadBytes.byteLength;
    const overwrite = this.fileBytes === 0 || this.fileBytes + bytes > FILE_BYTES;
    const content = overwrite ? this.overlap.map((batch) => batch.payload).join('') + payload : payload;
    const contentBytes = overwrite ? utf8.encode(content) : payloadBytes;
    for (;;) {
      try {
        await fs.writeTextFile(filePath, content, { append: !overwrite });
        if (overwrite) {
          this.contentHasher.reset();
          this.anchorValid = true;
        }
        if (this.anchorValid) {
          this.contentHasher.update(contentBytes);
        }
        this.fileBytes = (overwrite ? this.overlapBytes : this.fileBytes) + bytes;
        this.overlap.push({ payload, bytes });
        this.overlapBytes += bytes;
        while (this.overlapBytes > OVERLAP_BYTES) {
          this.overlapBytes -= this.overlap.shift()!.bytes;
        }
        return true;
      } catch (error) {
        const kind = classifyWriteError(error);
        if (kind === 'transient' && this.retryAttempt < this.options.maxRetries) {
          if (!overwrite) {
            // 追加写入发生瞬态异常时无法确认磁盘是否已部分/重复落盘，暂停本轮锚点直到下次轮转重写。
            this.anchorValid = false;
          }
          this.retryAttempt += 1;
          this.retryCount += 1;
          if (isNotFoundError(error) && this.logsDir) {
            try {
              await fs.mkdir(this.logsDir, { recursive: true });
            } catch {
              // 自愈失败也继续按原路径重试，让最终错误如实上报。
            }
          }
          await this.waitRetryDelay(this.retryAttempt);
          if (this.suspendCount > 0) return false;
          if (this.state !== 'ready') return false;
          continue;
        }

        this.degrade({
          phase: this.flushWaiters > 0 ? 'flush' : 'append',
          kind,
          message: `File log write failed: ${errorMessage(error)}`,
          attempt: this.retryAttempt,
          error,
        });
        return false;
      }
    }
  }

  private waitRetryDelay(attempt: number): Promise<void> {
    if (this.flushWaiters > 0) return Promise.resolve();
    this.cancelRetryWait();

    const backoff = this.options.retryBackoffMs;
    const delay = backoff[Math.min(attempt - 1, backoff.length - 1)] ?? 100;
    return new Promise<void>((resolve) => {
      this.retryResolve = () => {
        this.retryResolve = null;
        resolve();
      };
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        const finish = this.retryResolve;
        this.retryResolve = null;
        finish?.();
      }, delay);
    });
  }

  private cancelRetryWait(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const finish = this.retryResolve;
    this.retryResolve = null;
    finish?.();
  }

  private reportDiagnostic(diagnostic: FileLogDiagnostic): void {
    this.lastDiagnostic = diagnostic;
    if (this.inDiagnostic) return;
    this.inDiagnostic = true;
    try {
      this.options.onDiagnostic(diagnostic);
    } catch {
      // 诊断回调自身异常绝不影响写入流程，更不能递归。
    } finally {
      this.inDiagnostic = false;
    }
  }

  private degrade(diagnostic: FileLogDiagnostic): void {
    // 先完成状态切换与清理，再通知回调：回调里读状态或误入队都不能复活队列。
    this.cancelFlushTimer();
    this.cancelRetryWait();
    this.queue.length = 0;
    this.queueBytes = 0;
    this.pendingDroppedNotice = 0;
    this.retryAttempt = 0;
    this.state = 'degraded';
    this.reportDiagnostic(diagnostic);
  }

  private async runFlush(): Promise<void> {
    if (this.state === 'initializing' && this.initPromise) {
      await this.initPromise;
    }
    if (this.state !== 'ready') return;

    while (
      this.state === 'ready' &&
      this.suspendCount === 0 &&
      (this.queue.length > 0 || this.activeDrain)
    ) {
      await this.drain();
      if (this.state !== 'ready' || this.suspendCount > 0) return;
      if (this.queue.length === 0) return;
    }
  }

  private raceFlush(work: Promise<void>, timeoutMs: number): Promise<FlushFileLogsResult> {
    const waitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 0;
    return new Promise<FlushFileLogsResult>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (result: FlushFileLogsResult) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        resolve(result);
      };

      timer = setTimeout(() => {
        finish({
          flushed: this.pendingRemaining() === 0,
          timedOut: true,
          remaining: this.pendingRemaining(),
          state: this.state,
        });
      }, waitMs);

      const settle = () =>
        finish({
          flushed: this.pendingRemaining() === 0,
          timedOut: false,
          remaining: this.pendingRemaining(),
          state: this.state,
        });
      work.then(settle, settle);
    });
  }
}
