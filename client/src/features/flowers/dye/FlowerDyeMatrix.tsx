import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Grid3X3, Palette, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DYE_COLORS, DYE_SHADES, getDyeFlower, getDyeResult, getDyeRecipesByTarget, type DyeColor, type DyeRecipe } from '@/catalog/dyeLookup';
import { DyeFlowerIcon } from './DyeFlowerIcon';
import { DyeSwatch, swatches } from './DyeSwatch';
import { useDyeFrames } from './useDyeFrames';
import './flowerDyeMatrix.css';

const examples: Record<DyeColor, string> = {
  white: 'lily-bai', red: 'protea-hong', pink: 'rose-fen', purple: 'stock-zi', blue: 'rose-lan',
  cyan: 'lily-qing', green: 'sunflower-lv', yellow: 'sunflower-huang', orange: 'amaryllis-ju', black: 'lily-heirong',
};

function Axis({ color, column, active, ingredient }: {
  color: DyeColor; column?: boolean; active: boolean; ingredient: boolean;
}) {
  const { t } = useTranslation();
  const flower = getDyeFlower(examples[color]);
  return (
    <th scope={column ? 'col' : 'row'} data-active={active} data-ingredient={ingredient}
      style={{ '--dye': swatches[color] } as CSSProperties}>
      <div className={column ? 'flex flex-col items-center gap-1 py-1' : 'flex items-center gap-1.5 px-1'}>
        {flower && <DyeFlowerIcon flower={flower} compact />}
        {t(`flowerWorkbench.dye.colors.${color}`)}
      </div>
    </th>
  );
}

const directions: Record<string, [number, number]> = {
  ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
};

// Keep the 90 cells on one tab stop. Arrow keys skip the empty diagonal.
function moveFocus(event: KeyboardEvent<HTMLButtonElement>, row: number, col: number) {
  const delta = directions[event.key];
  if (!delta) return;
  event.preventDefault();
  const [dy, dx] = delta;
  const step = row + dy === col + dx ? 2 : 1;
  const table = event.currentTarget.closest('table');
  table?.rows[row + dy * step + 1]?.cells[col + dx * step + 1]?.querySelector('button')?.focus();
}

export function FlowerDyeMatrix({ renderRecipe }: { renderRecipe: (recipe: DyeRecipe) => ReactNode }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<DyeColor | null>(null);
  const [selected, setSelected] = useState<DyeRecipe | null>(null);
  const [cursor, setCursor] = useState<DyeRecipe | null>(null);
  const [tabCell, setTabCell] = useState('white-red');
  const chart = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const recipes = filter ? getDyeRecipesByTarget(filter) : [];
  const ingredients = new Set(recipes.flatMap(({ a, b }) => [a, b]));
  // Pin the exact orientation the user clicked, even across blur and detail navigation.
  const active = selected ?? cursor;
  const frames = useDyeFrames(active ? active.a + '-' + active.b : 'white-white', selected ? null : filter);
  const name = (color: DyeColor) => t(`flowerWorkbench.dye.colors.${color}`);
  function highlight(color: DyeColor | null) {
    setCursor(null);
    setFilter(color === filter ? null : color);
    setSelected(null);
    chart.current?.scrollIntoView?.({ block: 'nearest' });
  }
  function select(recipe: DyeRecipe) {
    setCursor(null);
    if (selected?.a === recipe.a && selected.b === recipe.b) {
      setSelected(null);
      return;
    }
    if (filter !== recipe.result) setFilter(null);
    setSelected(recipe);
    requestAnimationFrame(() => detail.current?.scrollIntoView?.({ block: 'nearest' }));
  }
  return (
    <div className="grid gap-3 @[1100px]:grid-cols-[minmax(0,1fr)_296px]">
      <div ref={chart} className="mp-surface min-w-0 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2">
          <h3 className="flex items-center gap-2 text-heading font-semibold">
            <Grid3X3 className="size-4 text-accent" />{t('flowerWorkbench.dye.chart')}
          </h3>
          <div className="flex min-h-7 items-center text-body text-text-secondary" aria-live="polite">
            {filter ? (
              <button type="button" className="mp-dex-chip" aria-pressed onClick={() => highlight(null)}>
                {t('flowerWorkbench.dye.summary', { color: name(filter), count: recipes.length })}
                <X className="size-3.5" />
              </button>
            ) : t('flowerWorkbench.dye.pairCount', { count: DYE_COLORS.length * (DYE_COLORS.length - 1) / 2 })}
          </div>
        </div>
        <div className="overflow-x-auto snap-x snap-proximity scroll-pl-24">
          <div className="mp-dye-stage">
            <table className="mp-dye-matrix text-body" aria-label={t('flowerWorkbench.dye.chart')}
              onMouseOver={event => {
                if (cursor && (event.target as Element).closest('th, td[data-empty]')) setCursor(null);
              }}
              onMouseLeave={() => setCursor(null)} onBlur={() => setCursor(null)}>
              <thead>
                <tr>
                  <th scope="col" className="text-text-muted">{t('flowerWorkbench.dye.material')}</th>
                  {DYE_COLORS.map(b => <Axis key={b} color={b} column active={active?.b === b} ingredient={ingredients.has(b)} />)}
                </tr>
              </thead>
              <tbody>
                {DYE_COLORS.map((a, row) => (
                  <tr key={a}>
                    <Axis color={a} active={active?.a === a} ingredient={ingredients.has(a)} />
                    {DYE_COLORS.map((b, col) => {
                      const result = getDyeResult(a, b);
                      const cell = a + '-' + b;
                      if (!result) return (
                        <td key={b} data-empty className="text-text-muted">
                          <span data-cell={cell}>—</span>
                        </td>
                      );
                      const recipe = { a, b, result };
                      return (
                        <td key={b}>
                          <button type="button" tabIndex={tabCell === cell ? 0 : -1}
                            data-cell={cell}
                            aria-label={`${name(a)} + ${name(b)} → ${name(result)}`}
                            aria-expanded={selected?.a === a && selected.b === b}
                            data-match={filter ? filter === result : undefined}
                            style={{ '--dye': swatches[result] } as CSSProperties}
                            onMouseMove={() => {
                              if (!selected && (cursor?.a !== a || cursor.b !== b)) setCursor(recipe);
                            }}
                            onFocus={() => {
                              setTabCell(cell);
                              if (!selected) setCursor(recipe);
                            }}
                            onKeyDown={event => moveFocus(event, row, col)}
                            onClick={() => select(recipe)}>
                            {name(result)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div ref={frames} aria-hidden="true" className="mp-dye-frames"
              style={{ '--frame-color': filter ? swatches[filter] : 'var(--color-accent)' } as CSSProperties} />
          </div>
        </div>
      </div>
      {selected && (
        <div ref={detail} key={selected.a + selected.b} className="relative min-w-0 scroll-mb-4 @[1100px]:col-span-2">
          <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost absolute right-3 top-3"
            aria-label={t('flowerWorkbench.dye.collapse')} onClick={() => {
              const cell = chart.current?.querySelector<HTMLButtonElement>('td button[aria-expanded=true]');
              setSelected(null);
              cell?.focus();
              setCursor(null);
            }}>
            <X className="size-4" />
          </button>
          {renderRecipe(selected)}
        </div>
      )}
      <section className="mp-surface flex min-w-0 flex-col gap-3 p-4 @[1100px]:col-start-2 @[1100px]:row-start-1">
        <h3 className="flex items-center gap-2 text-heading font-semibold">
          <Palette className="size-4 text-accent" />{t('flowerWorkbench.dye.palette')}
        </h3>
        <p className="text-caption text-text-secondary">{t('flowerWorkbench.dye.filterHint')}</p>
        <div className="grid flex-1 gap-1 @[600px]:grid-cols-2 @[1100px]:grid-cols-1">
          {DYE_COLORS.map(color => (
            <button type="button" key={color} aria-pressed={color === filter} onClick={() => highlight(color)}
              style={{ '--dye': swatches[color] } as CSSProperties}
              className="mp-dye-palette-row flex min-h-10 items-center justify-between gap-2 rounded-md px-2 text-body font-medium hover:bg-bg-hover aria-pressed:text-choice">
              <DyeSwatch color={color} />
              <span aria-hidden="true" className="flex h-6 w-2/3 shrink gap-0.5 overflow-hidden rounded-md ring-1 ring-border">
                {DYE_SHADES[color].map(hex => <span key={hex} title={hex} className="flex-1" style={{ backgroundColor: hex }} />)}
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
