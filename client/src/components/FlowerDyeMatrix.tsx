import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Grid3X3, Palette, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DYE_COLORS, DYE_SHADES, getDyeResult, getDyeRecipesByTarget, type DyeColor, type DyeRecipe } from '@/utils/flowerHairDye';
import { flowerTargets } from '@/utils/handbookFlowers';
import { getFlowerIconName } from '@/utils/flowerHybrid';
import { HandbookItemIcon } from './handbook/HandbookItemIcon';
import './flowerDyeMatrix.css';

// Use easily distinguished category markers even where two in-game shades look alike.
const swatches: Record<DyeColor, string> = {
  white: '#fff', red: '#ef565f', pink: '#f794bf', purple: '#a273e0', blue: '#5286e8',
  cyan: '#4bd3d8', green: '#67bc72', yellow: '#f5cf50', orange: '#f79842', black: '#272936',
};

const examples: Record<DyeColor, string> = {
  white: 'lily-bai', red: 'protea-hong', pink: 'rose-fen', purple: 'stock-zi', blue: 'rose-lan',
  cyan: 'lily-qing', green: 'sunflower-lv', yellow: 'sunflower-huang', orange: 'amaryllis-ju', black: 'lily-heirong',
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

function Axis({ color, column, active }: { color: DyeColor; column?: boolean; active: boolean }) {
  const { t } = useTranslation();
  const flower = flowerTargets.get(examples[color]);
  return (
    <th scope={column ? 'col' : 'row'} data-active={active}>
      <div className={column ? 'flex flex-col items-center gap-1 py-1' : 'flex items-center gap-1.5 px-1'}>
        {flower && <HandbookItemIcon name={getFlowerIconName(flower.family, flower.color)} size={26} rounded />}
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
  const [hover, setHover] = useState<DyeRecipe | null>(null);
  const [focus, setFocus] = useState<DyeRecipe | null>(null);
  const [tabCell, setTabCell] = useState('white-red');
  const chart = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const active = hover ?? focus ?? selected;
  const name = (color: DyeColor) => t(`flowerWorkbench.dye.colors.${color}`);
  function highlight(color: DyeColor | null) {
    setFilter(color === filter ? null : color);
    setSelected(null);
    chart.current?.scrollIntoView?.({ block: 'nearest' });
  }
  function select(recipe: DyeRecipe) {
    if (selected?.a === recipe.a && selected.b === recipe.b) {
      setSelected(null);
      return;
    }
    if (filter !== recipe.result) setFilter(null);
    setHover(null);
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
                {t('flowerWorkbench.dye.summary', { color: name(filter), count: getDyeRecipesByTarget(filter).length })}
                <X className="size-3.5" />
              </button>
            ) : t('flowerWorkbench.dye.pairCount', { count: DYE_COLORS.length * (DYE_COLORS.length - 1) / 2 })}
          </div>
        </div>
        <div className="overflow-x-auto snap-x snap-proximity scroll-pl-24">
          <table className="mp-dye-matrix text-body" aria-label={t('flowerWorkbench.dye.chart')}
            onBlur={() => setFocus(null)}>
            <thead>
              <tr>
                <th scope="col" className="text-text-muted">{t('flowerWorkbench.dye.material')}</th>
                {DYE_COLORS.map(b => <Axis key={b} color={b} column active={active?.b === b} />)}
              </tr>
            </thead>
            <tbody>
              {DYE_COLORS.map((a, row) => (
                <tr key={a}>
                  <Axis color={a} active={active?.a === a} />
                  {DYE_COLORS.map((b, col) => {
                    const result = getDyeResult(a, b);
                    if (!result) return <td key={b} className="text-text-muted">—</td>;
                    const cell = a + '-' + b;
                    const recipe = { a, b, result };
                    return (
                      <td key={b}>
                        <button type="button" tabIndex={tabCell === cell ? 0 : -1}
                          aria-label={`${name(a)} + ${name(b)} → ${name(result)}`}
                          aria-expanded={selected?.a === a && selected.b === b}
                          data-axis={active?.a === a || active?.b === b}
                          data-match={filter ? filter === result : undefined}
                          style={{ '--dye': swatches[result] } as CSSProperties}
                          onMouseMove={() => {
                            if (hover?.a !== a || hover.b !== b) setHover(recipe);
                          }}
                          onMouseLeave={() => setHover(null)}
                          onFocus={() => { setTabCell(cell); setFocus(recipe); }}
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
        </div>
      </div>
      {selected && (
        <div ref={detail} key={selected.a + selected.b} className="relative min-w-0 scroll-mb-4 @[1100px]:col-span-2">
          <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost absolute right-3 top-3"
            aria-label={t('flowerWorkbench.dye.collapse')} onClick={() => {
              const cell = chart.current?.querySelector<HTMLButtonElement>('td button[aria-expanded=true]');
              setSelected(null);
              cell?.focus();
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
              className="flex min-h-10 items-center justify-between gap-2 rounded-md px-2 text-body font-medium hover:bg-bg-hover aria-pressed:bg-[var(--mp-selected-bg)] aria-pressed:text-choice">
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
