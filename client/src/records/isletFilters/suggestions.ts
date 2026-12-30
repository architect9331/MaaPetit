import { matchesHandbookQuery } from '@/catalog/gameNames';
import type { Choice, Section } from '@/catalog/anchorCatalog';
import type { Marked } from '@/records/marks';
import type { Plan } from './planner';

export function suggestions(catalog: Choice[], plan: Plan, opened: Marked, query: string,
  label: (section: Section) => string) {
  return catalog.filter(({ key, section, name, icon, aliases }) => {
    if (plan.missingOnly && typeof key === 'string') {
      if (key.startsWith('id:') && plan.caught?.has(key.slice(3))) return false;
      if (key.startsWith('card:') && opened?.has(key.slice(5))) return false;
    }
    return !query || matchesHandbookQuery(query, name, icon, label(section), ...aliases ?? []);
  });
}
