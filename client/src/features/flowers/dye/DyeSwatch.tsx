import { useTranslation } from 'react-i18next';
import type { DyeColor } from '@/catalog/dyeLookup';

// Use easily distinguished category markers even where two in-game shades look alike.
export const swatches: Record<DyeColor, string> = {
  white: '#fff', red: '#ef565f', pink: '#f794bf', purple: '#a273e0', blue: '#5286e8',
  cyan: '#4bd3d8', green: '#67bc72', yellow: '#f5cf50', orange: '#f79842', black: '#272936',
};

export function DyeSwatch({ color, dotOnly = false }: { color: DyeColor; dotOnly?: boolean }) {
  const { t } = useTranslation();
  const name = t(`flowerWorkbench.dye.colors.${color}`);
  return (
    <span className="inline-flex items-center gap-1.5" title={name}>
      <span className="size-3 shrink-0 rounded-full ring-1 ring-text-secondary/35" style={{ backgroundColor: swatches[color] }} />
      <span className={dotOnly ? 'sr-only' : undefined}>{name}</span>
    </span>
  );
}
