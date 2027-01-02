import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { livingCandidates } from '@/records/living';
import { livingItemName, type LivingCatalog } from '@/catalog/livingCatalog';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { SearchInput } from '@/components/ui/SearchInput';

/** 从当前图鉴搜索并添加一件尚未列出的物品。制作队列只列可制作的，愿望单不限来源。 */
export function LivingSearch({ catalog, exclude, mode, disabled, placeholder, noMatch, onAdd }: {
  catalog: LivingCatalog;
  exclude: ReadonlySet<string>;
  mode: 'wish' | 'craft';
  disabled?: boolean;
  placeholder: string;
  noMatch: string;
  onAdd: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const craft = mode === 'craft';
  const show = open && !disabled && (craft || !!query.trim());
  const found = useMemo(
    () => show ? livingCandidates(catalog, mode, query, language, exclude) : [],
    [catalog, mode, query, language, exclude, show],
  );
  // 点到外面就收起；列表里的按钮不抢搜索框的焦点，用 Tab 离开也会收起
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node | null)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div
      ref={box}
      className="relative w-full sm:w-[300px]"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <SearchInput
        type="text"
        value={query}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onChange={(value) => {
          setQuery(value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false);
        }}
        placeholder={placeholder}
        clear={{ label: t('cookingWorkbench.clearSearch'), onClick: () => setQuery('') }}
        data-craft-search={craft || undefined}
        data-wish-search={!craft || undefined}
      />
      {show && (
        <div className="absolute left-0 right-0 top-9 z-20 max-h-[360px] overflow-auto rounded-md border border-border bg-bg-elevated py-1 shadow-lg">
          {found.length === 0 && <p className="px-3 py-2 text-xs text-text-secondary">{noMatch}</p>}
          {found.map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onAdd(String(item.id));
                setQuery('');
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-bg-hover"
              data-craft-result={craft ? item.id : undefined}
              data-wish-result={!craft ? item.id : undefined}
            >
              <HandbookItemIcon name={item.name} size={22} />
              <span className="min-w-0 flex-1 truncate font-semibold text-text-primary">{livingItemName(item, language)}</span>
              <Plus className="h-3.5 w-3.5 shrink-0 text-accent" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
