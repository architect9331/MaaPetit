export const sections = ['charts', 'detail', 'ranking', 'profit', 'comparison'] as const;
export type Section = typeof sections[number];
export type Layout = { order: Section[]; hidden: Section[] };

export function normalizeLayout(value?: unknown): Layout {
  const raw = value as Partial<Layout> | null;
  const valid = (items: unknown) => Array.isArray(items)
    ? items.filter((x): x is Section => sections.includes(x)) : [];
  const order = [...new Set([...valid(raw?.order), ...sections])];
  const hidden = [...new Set(valid(raw?.hidden))];
  return { order, hidden: hidden.length === order.length ? [] : hidden };
}
