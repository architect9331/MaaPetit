/**
 * 每日手账：事项仅保存在本机 localStorage。
 * 完成状态按「周期键」记录，跨过 06:00 或周一 06:00 后无需迁移数据即可自动翻页。
 */

export type JournalScope = 'daily' | 'weekly';

export type JournalTag =
  | 'achievement'
  | 'cooking'
  | 'neighbor'
  | 'crop'
  | 'flower'
  | 'misc'
  | 'starsea'
  | 'fishing';

export interface JournalEntry {
  id: string;
  title: string;
  note: string;
  tag: JournalTag | '';
  scope: JournalScope;
  /** 完成时对应的周期键；与当前周期不一致即视为未完成 */
  doneKey: string | null;
  createdAt: number;
}

interface JournalStorage {
  version: 1;
  /** 是否已经完成首次初始化（首次进入时用模板预填每日/每周事项） */
  initialized?: boolean;
  entries: JournalEntry[];
}

const STORAGE_KEY = 'maapetit-journal-v1';
const DAY_MS = 86_400_000;

export const JOURNAL_RESET_HOUR = 6;

const pad = (value: number) => String(value).padStart(2, '0');

const formatKey = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** 每日事项周期键：06:00 之前仍算前一天 */
export function journalDailyKey(now = Date.now()): string {
  return formatKey(new Date(now - JOURNAL_RESET_HOUR * 3_600_000));
}

/** 每周事项周期键：以周一 06:00 为界 */
export function journalWeeklyKey(now = Date.now()): string {
  const shifted = new Date(now - JOURNAL_RESET_HOUR * 3_600_000);
  const mondayOffset = (shifted.getDay() + 6) % 7;
  return formatKey(
    new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate() - mondayOffset),
  );
}

export function journalPeriodKey(scope: JournalScope, now = Date.now()): string {
  return scope === 'daily' ? journalDailyKey(now) : journalWeeklyKey(now);
}

/** 距下一次每日 06:00 重置的时间戳 */
export function nextJournalDailyReset(now = Date.now()): number {
  const date = new Date(now);
  const reset = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    JOURNAL_RESET_HOUR,
    0,
    0,
    0,
  ).getTime();
  return reset > now ? reset : reset + DAY_MS;
}

/** 距下一次周一 06:00 重置的时间戳 */
export function nextJournalWeeklyReset(now = Date.now()): number {
  const date = new Date(now);
  const mondayOffset = (date.getDay() + 6) % 7;
  const reset = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - mondayOffset,
    JOURNAL_RESET_HOUR,
    0,
    0,
    0,
  ).getTime();
  return reset > now ? reset : reset + 7 * DAY_MS;
}

export function isJournalEntryDone(entry: JournalEntry, now = Date.now()): boolean {
  return entry.doneKey !== null && entry.doneKey === journalPeriodKey(entry.scope, now);
}

export function countJournalDone(
  entries: JournalEntry[],
  scope: JournalScope,
  now = Date.now(),
): { done: number; total: number } {
  const scoped = entries.filter((entry) => entry.scope === scope);
  return {
    done: scoped.filter((entry) => isJournalEntryDone(entry, now)).length,
    total: scoped.length,
  };
}

export function createJournalEntry(input: {
  title: string;
  note?: string;
  tag?: JournalTag | '';
  scope: JournalScope;
  id: string;
}): JournalEntry {
  return {
    id: input.id,
    title: input.title.trim(),
    note: (input.note ?? '').trim(),
    tag: input.tag ?? '',
    scope: input.scope,
    doneKey: null,
    createdAt: Date.now(),
  };
}

function isJournalScope(value: unknown): value is JournalScope {
  return value === 'daily' || value === 'weekly';
}

function sanitizeEntry(raw: unknown): JournalEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  if (!title || !isJournalScope(item.scope)) return null;
  return {
    id: typeof item.id === 'string' && item.id ? item.id : `journal-${Math.random().toString(36).slice(2, 9)}`,
    title,
    note: typeof item.note === 'string' ? item.note : '',
    tag: typeof item.tag === 'string' ? (item.tag as JournalTag) : '',
    scope: item.scope,
    doneKey: typeof item.doneKey === 'string' ? item.doneKey : null,
    createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
  };
}

export interface JournalSnapshot {
  entries: JournalEntry[];
  /** false 表示本机从未初始化过手账，调用方应用模板预填 */
  initialized: boolean;
}

export function loadJournalState(): JournalSnapshot {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { entries: [], initialized: false };
    const parsed = JSON.parse(raw) as Partial<JournalStorage>;
    if (!Array.isArray(parsed.entries)) return { entries: [], initialized: false };
    const entries = parsed.entries
      .map(sanitizeEntry)
      .filter((entry): entry is JournalEntry => entry !== null);
    return { entries, initialized: parsed.initialized === true || entries.length > 0 };
  } catch {
    return { entries: [], initialized: false };
  }
}

export function saveJournalEntries(entries: JournalEntry[]): void {
  try {
    const payload: JournalStorage = { version: 1, initialized: true, entries };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 存储不可用时静默降级为内存态，刷新后最多丢失本次改动
  }
}
