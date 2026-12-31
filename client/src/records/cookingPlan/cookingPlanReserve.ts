/**
 * 「单独保留」: how many of an ingredient to keep per star level, and which levels may be used. A row can also be for a
 * whole kind of ingredients (catalog/ingredientKinds.ts): then for each of them, whichever row keeps more.
 * Its shape, cleaning and editing, and how the agent gets it; what is left to use is worked out in
 * cookingPlanStock.ts.
 */
import { cookingItems } from '@/catalog/handbookCooking';
import { isKind, kindMembers, kindsOf } from '@/catalog/ingredientKinds';
import { readReserveOption } from '@/records/cookingOption';
import { starSlots } from '@/records/inventory';

/** 指定食材最高用到几星；3 表示不限 */
export type AutoCookStars = 1 | 2 | 3;
/** 保留数量按星级填：有星级的食材 1～3，没有星级的食材只有一级，用 0（NO_STAR_LEVEL） */
export type ReserveLevel = 0 | 1 | 2 | 3;
export type ReserveLevelKey = '0' | '1' | '2' | '3';

/**
 * 一种食材的保留数量，交给智能体也是这个格式：
 * - stars：指定了这种食材的槽位只用这几个星级；没有这一项时按全局的「默认可用星级」。没有星级的食材不设。
 * - keep：每个星级做完后至少留几个（KEEP_ALL 全部保留），键是星级（"1"～"3"，没有星级的食材用 "0"），缺的星级按 0。
 */
export interface ReserveEntry {
  stars?: AutoCookStars[];
  keep: Partial<Record<ReserveLevelKey, number>>;
}

/**
 * 保留数量的一项：按星级填的 ReserveEntry，或旧格式的一个数（所有星级合计）。
 * 旧格式只为读作者本机已经存的设置：智能体照旧按合计遵守，编辑器标成「旧格式」，一改就换成按星级填。
 */
export type ReserveValue = ReserveEntry | number;

export const AUTO_COOK_STARS: readonly AutoCookStars[] = [1, 2, 3];
export const AUTO_COOK_MAX_RESERVE = 999;
/** ∞: none of this star level may be used */
export const KEEP_ALL = -1;
/** 没有星级的材料（库存记录里只有一个数）在保留数量里用的星级键 */
export const NO_STAR_LEVEL = 0;

const starLevels = (id: string): ReserveLevel[] => (starSlots(id) === 3 ? [1, 2, 3] : [NO_STAR_LEVEL]);

/** 这种食材保留数量的星级：有星级的 1、2、3，没有星级的只有 0；一整类的是它的食材有的 */
export function reserveLevels(id: string): ReserveLevel[] {
  return isKind(id) ? [...new Set([...kindMembers(id)].flatMap(starLevels))].sort() : starLevels(id);
}

export function isLegacyReserve(value: ReserveValue | undefined): value is number {
  return typeof value === 'number';
}

/** 这一项有没有要遵守的：旧格式大于 0，或设了星级范围、某个星级要留 */
export function reserveActive(value: ReserveValue | undefined): boolean {
  if (value === undefined) return false;
  if (isLegacyReserve(value)) return value > 0;
  return Boolean(value.stars?.length) || Object.values(value.keep).some(Boolean);
}

/** 这个星级能不能用：没有星级的总能用；有星级的按这种食材自己的星级范围，没设时按全局上限 */
export function levelAllowed(level: ReserveLevel, value: ReserveValue | undefined, maxStars: AutoCookStars = 3): boolean {
  if (level === NO_STAR_LEVEL) return true;
  const own = value !== undefined && !isLegacyReserve(value) ? value.stars : undefined;
  return own?.length ? own.includes(level) : level <= maxStars;
}

/** How many of this level stay: the row of the ingredient itself (`value`) or one for a kind it belongs to, whichever keeps more */
export function keepAt(
  id: string,
  level: ReserveLevel,
  value: ReserveValue | undefined,
  reserve?: Readonly<Record<string, ReserveValue>>,
): number {
  const counts = [value, ...(reserve ? kindsOf(id).map((kind) => reserve[kind]) : [])]
    .map((entry) => (typeof entry === 'object' ? entry.keep[level] ?? 0 : 0));
  return counts.includes(KEEP_ALL) ? KEEP_ALL : Math.max(...counts);
}

/** 指定了这种食材的槽位能用的星级：它自己的星级范围，没设时按全局上限；没有星级的食材只有 0 */
export function reserveStars(id: string, value: ReserveValue | undefined, maxStars: AutoCookStars = 3): ReserveLevel[] {
  return reserveLevels(id).filter((level) => levelAllowed(level, value, maxStars));
}

/** 这一项按星级的形式：旧格式的一个数换成空的按星级（不猜怎么拆分合计数） */
export function entryOf(value: ReserveValue | undefined): ReserveEntry {
  return value === undefined || isLegacyReserve(value) ? { keep: {} } : value;
}

function clampReserve(raw: unknown): number | null {
  // 只认数字和数字字符串：null、false、""、[] 不当作 0，true 不当作 1
  if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) return null;
  const count = Math.trunc(Number(raw));
  return Number.isFinite(count) ? Math.min(AUTO_COOK_MAX_RESERVE, Math.max(0, count)) : null;
}

/** 一种食材按星级的保留：只留它有的星级，个数取 0 到 999 的整数；星级范围只留 1～3，空的去掉（按全局） */
export function sanitizeReserveEntry(id: string, value: unknown): ReserveEntry {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const levels = reserveLevels(id);
  const keep: ReserveEntry['keep'] = {};
  const counts = raw.keep && typeof raw.keep === 'object' && !Array.isArray(raw.keep) ? (raw.keep as Record<string, unknown>) : {};
  for (const level of levels) {
    const rawCount = counts[String(level)];
    const count = rawCount === KEEP_ALL || rawCount === '-1' ? KEEP_ALL : clampReserve(rawCount);
    if (count !== null && counts[String(level)] !== undefined) keep[String(level) as ReserveLevelKey] = count;
  }
  const stars = !isKind(id) && Array.isArray(raw.stars) && levels[0] !== NO_STAR_LEVEL
    ? AUTO_COOK_STARS.filter((level) => (raw.stars as unknown[]).includes(level))
    : [];
  return stars.length ? { stars, keep } : { keep };
}

/** 保留数量：只留认识的食材；旧格式的一个数保留原样（取 0 到 999 的整数），其余按 sanitizeReserveEntry */
export function sanitizeReserve(value: unknown): Record<string, ReserveValue> {
  const reserve: Record<string, ReserveValue> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return reserve;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isKind(id) && !cookingItems[id]) continue;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      reserve[id] = sanitizeReserveEntry(id, raw);
      continue;
    }
    if (isKind(id)) continue;
    const count = clampReserve(raw);
    if (count !== null) reserve[id] = count;
  }
  return reserve;
}

/** 交给智能体的保留数量：去掉不起作用的项，按星级的只带非零值（含全部保留的 -1） */
export function reserveParam(reserve: Readonly<Record<string, ReserveValue>>): Record<string, ReserveValue> {
  const sent: Record<string, ReserveValue> = {};
  for (const [id, value] of Object.entries(reserve)) {
    if (!reserveActive(value)) continue;
    if (isLegacyReserve(value)) {
      sent[id] = value;
      continue;
    }
    const keep = Object.fromEntries(Object.entries(value.keep).filter(([, count]) => count));
    sent[id] = value.stars?.length ? { stars: [...value.stars], keep } : { keep };
  }
  return sent;
}

/** 选项里的保留数量；不是 JSON 或形状不对时返回 null */
export function reserveFromOption(value: string): Record<string, ReserveValue> | null {
  const raw = readReserveOption(value);
  return raw && sanitizeReserve(raw);
}

/** 和 autoCookParams 的 reserve 一样，只是留着 0 和不起作用的项：编辑时把个数清空，这一行不会消失 */
export function reserveOptionValue(reserve: Readonly<Record<string, ReserveValue>>): string {
  return JSON.stringify(sanitizeReserve(reserve));
}

/*
 * 保留数量的增删改。工作台的 store 和任务选项的编辑器共用，都返回新的值，其余的校验交给 sanitizeReserve。
 */

/** 怎么改单独保留的数量：拿到现在的，给出改过的（和 `EditEntries` 一样） */
export type EditReserve = (reserve: Readonly<Record<string, ReserveValue>>) => Record<string, ReserveValue>;

/** 加一种要保留的食材：按星级，都先填 0，星级范围按全局；已经有了就原样返回 */
export function addReserve(reserve: Readonly<Record<string, ReserveValue>>, material: string): Record<string, ReserveValue> {
  return material in reserve ? { ...reserve } : { ...reserve, [material]: { keep: {} } };
}

export function removeReserve(reserve: Readonly<Record<string, ReserveValue>>, material: string): Record<string, ReserveValue> {
  const next = { ...reserve };
  delete next[material];
  return next;
}

/**
 * 设一种食材某个星级的保留个数（个数的取整和上下限交给 sanitizeReserve）。
 * 旧格式的一项一改就换成按星级：只填这一级，其余为 0，不自动拆分原来的合计数。
 */
export function setReserveKeep(
  reserve: Readonly<Record<string, ReserveValue>>,
  material: string,
  level: ReserveLevel,
  count: number,
): Record<string, ReserveValue> {
  const entry = entryOf(reserve[material]);
  const keep = { ...entry.keep, [String(level)]: Number.isFinite(count) ? count : 0 };
  return { ...reserve, [material]: { ...entry, keep } };
}

/**
 * 设一种食材能用哪些星级，其余的全部保留（∞）；空数组表示不单独设，按全局的「默认可用星级」。
 * 旧格式的一项一改就换成按星级，各星级保留先填 0。
 */
export function setReserveStars(
  reserve: Readonly<Record<string, ReserveValue>>,
  material: string,
  stars: readonly AutoCookStars[],
): Record<string, ReserveValue> {
  const entry = entryOf(reserve[material]);
  const chosen = AUTO_COOK_STARS.filter((level) => stars.includes(level));
  return { ...reserve, [material]: chosen.length ? { stars: chosen, keep: entry.keep } : { keep: entry.keep } };
}

// ∞ 是每个星级独立的保留值。手动填写有限个数时，沿用单种食材可放开默认星级的规则。
export function setReserveLevel(
  reserve: Readonly<Record<string, ReserveValue>>,
  material: string,
  level: ReserveLevel,
  count: number,
  maxStars?: AutoCookStars,
): Record<string, ReserveValue> {
  const next = setReserveKeep(reserve, material, level, Math.max(KEEP_ALL, Math.min(AUTO_COOK_MAX_RESERVE, count)));
  if (isKind(material) || count === KEEP_ALL) return next;
  const allowed = reserveStars(material, reserve[material], maxStars);
  if (allowed.includes(level)) return next;
  return setReserveStars(next, material, AUTO_COOK_STARS.filter((star) => star === level || allowed.includes(star)));
}
