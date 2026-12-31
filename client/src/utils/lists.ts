/** 只替换 id 匹配的元素，其余元素保持原引用 */
export const mapById = <T extends { id: string }>(
  items: T[],
  id: string,
  update: (item: T) => T,
): T[] => items.map((item) => (item.id === id ? update(item) : item));

/**
 * 将数组中 from 位置的元素移动到 to 位置，返回新数组。
 * 下标越界或位置未变化时返回原数组（同一引用）。
 */
export const moveItem = <T>(items: T[], from: number, to: number): T[] => {
  const len = items.length;
  if (from < 0 || from >= len || to < 0 || to >= len || from === to) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};
