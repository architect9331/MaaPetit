/**
 * What is set for a whole plan of 自动做菜, a row each: its default, how a value is read (saved here, or given by the task's
 * options), and what the agent calls it. The type of a setting, the cleaning, what is saved and what is sent all come from
 * its row, and the stock estimate gets every setting (StockLimits).
 *
 * Another setting takes a row, its control in CookingAutoCookPanel, and the agent reading its parameter
 * (`cooking/plans/l4/options.py`). Without a case in `tests/fixtures/plan_cases.json` the tests of either side say so.
 */
import {
  AUTO_COOK_STARS,
  reserveFromOption,
  reserveParam,
  sanitizeReserve,
  type AutoCookStars,
  type ReserveValue,
} from './cookingPlanReserve';

export type AutoCookQuality = 'white' | 'blue' | 'purple' | 'gold';
export const AUTO_COOK_QUALITIES: readonly AutoCookQuality[] = ['white', 'blue', 'purple', 'gold'];

interface Setting<T> {
  param: string;
  default: T;
  /** undefined for what is none of its values */
  read: (raw: unknown) => T | undefined;
  /** What the agent gets, when that is not the value as it is saved */
  send?: (value: T) => unknown;
}

const setting = <T>(row: Setting<T>): Setting<T> => row;
const oneOf = <T>(values: readonly T[]) => (raw: unknown) => values.find((value) => value === raw);

const PLAN_SETTINGS = {
  /** 食材品质范围 */
  maxQuality: setting<AutoCookQuality>({ param: 'max_quality', default: 'blue', read: oneOf(AUTO_COOK_QUALITIES) }),
  /** 默认可用星级；3 表示不限 */
  maxStars: setting<AutoCookStars>({ param: 'max_stars', default: 3, read: oneOf(AUTO_COOK_STARS) }),
  /**
   * 单独保留：材料 id → 按星级的保留和星级范围（见 ReserveEntry），任务选项里是它的 JSON 文本。
   * 指定的和游戏自动放的槽位都守保留数量（智能体的 `slot_guard.py`）；都是 0 也不设星级范围时不起作用，留在列表里方便再改
   */
  reserve: setting<Record<string, ReserveValue>>({
    param: 'reserve',
    default: {},
    read: (raw) => (typeof raw === 'string' ? reserveFromOption(raw) ?? undefined : sanitizeReserve(raw)),
    send: reserveParam,
  }),
  /** 今日熟练度已满时跳过 */
  stopWhenFull: setting<boolean>({ param: 'stop_when_daily_full', default: false, read: (raw) => raw === true }),
};

export type PlanSettings = { [Name in keyof typeof PLAN_SETTINGS]: (typeof PLAN_SETTINGS)[Name]['default'] };

const ROWS = Object.entries(PLAN_SETTINGS) as [keyof PlanSettings, Setting<unknown>][];
const collect = <T>(value: (row: Setting<unknown>, name: keyof PlanSettings) => unknown) =>
  Object.fromEntries(ROWS.map(([name, row]) => [name, value(row, name)])) as T;

export const DEFAULT_PLAN_SETTINGS = collect<PlanSettings>((row) => row.default);

/** What is saved of a plan's settings; `defaults` for a value that is none */
export function readPlanSettings(saved: Partial<Record<keyof PlanSettings, unknown>>, defaults: PlanSettings): PlanSettings {
  return collect((row, name) => row.read(saved[name]) ?? defaults[name]);
}

/** The settings as the agent gets them */
export function planSettingParams(settings: PlanSettings): Record<string, unknown> {
  return Object.fromEntries(ROWS.map(([name, { param, send }]) => [param, send ? send(settings[name]) : settings[name]]));
}

/** The settings that the parameters of a task come to; undefined for a value that is none */
export function planSettingsOf(params: Record<string, unknown>): Partial<PlanSettings> {
  return collect((row) => row.read(params[row.param]));
}
