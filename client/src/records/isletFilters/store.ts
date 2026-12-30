import { sections, type Section } from '@/catalog/anchorCatalog';
import { createDeviceRecord, useDeviceRecord } from '@/records/device';

const expanded = createDeviceRecord<ReadonlySet<Section>>('maapetit-starsea-rows-v1', {
  read(stored) {
    const data = stored as { schema_version?: unknown; expanded?: unknown } | null;
    const list = data?.schema_version === 1 && Array.isArray(data.expanded) ? data.expanded : [];
    return new Set(sections.filter((section) => list.includes(section)));
  },
  write: (next) => ({ schema_version: 1, expanded: [...next] }),
});

export const readAnchorSections = expanded.read;
export const useAnchorSections = () => useDeviceRecord(expanded);

export function toggleAnchorSection(section: Section) {
  expanded.change((current) => {
    const next = new Set(current);
    if (next.has(section)) next.delete(section);
    else next.add(section);
    return next;
  });
}
