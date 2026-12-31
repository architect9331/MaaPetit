import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { SwitchButton } from '@/components/ui/FormControls';
import {
  DAILY_CHECKLIST_CATEGORIES,
  isValidExternalUrl,
  type DailyChecklistCategoryId,
  type ResolvedChecklistItem,
} from '@/records/dailyChecklist';

interface CustomizeDialogProps {
  open: boolean;
  onClose: () => void;
  items: readonly ResolvedChecklistItem[];
  hiddenIds: ReadonlySet<string>;
  autoSyncTasks: boolean;
  onToggleAutoSync: (enabled: boolean) => void;
  onToggleHidden: (itemId: string) => void;
  onShowAll: () => void;
  onAddCustom: (input: {
    title: string;
    desc?: string;
    category: DailyChecklistCategoryId;
    maxSteps: number;
    externalUrl?: string;
  }) => void;
  onRemoveCustom: (itemId: string) => void;
}

export function CustomizeDialog({
  open,
  onClose,
  items,
  hiddenIds,
  autoSyncTasks,
  onToggleAutoSync,
  onToggleHidden,
  onShowAll,
  onAddCustom,
  onRemoveCustom,
}: CustomizeDialogProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [category, setCategory] = useState<DailyChecklistCategoryId>('quick');
  const [maxSteps, setMaxSteps] = useState(1);
  const [externalUrl, setExternalUrl] = useState('');
  const [urlError, setUrlError] = useState(false);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    const cleanUrl = externalUrl.trim();
    if (cleanUrl && !isValidExternalUrl(cleanUrl)) {
      setUrlError(true);
      return;
    }
    setUrlError(false);
    onAddCustom({
      title: cleanTitle,
      desc: desc.trim(),
      category,
      maxSteps,
      externalUrl: cleanUrl || undefined,
    });
    setTitle('');
    setDesc('');
    setMaxSteps(1);
    setExternalUrl('');
  };

  return (
    <DialogFrame
      open={open}
      onClose={onClose}
      title={t('dailyChecklist.customizeTitle')}
      description={t('dailyChecklist.customizeDesc')}
      width={680}
      closeLabel={t('common.close')}
      footer={
        <button type="button" onClick={onClose} className="mp-btn mp-btn-sm mp-btn-primary">
          {t('common.done')}
        </button>
      }
    >
      <div className="space-y-5 pb-2">
        {/* Auto-sync toggle */}
        <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-bg-elevated px-4 py-3">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-semibold text-text-primary">
              {t('dailyChecklist.autoSyncLabel')}
            </p>
            <p className="text-xs text-text-secondary">
              {t('dailyChecklist.autoSyncHint')}
            </p>
          </div>
          <SwitchButton
            ariaLabel={t('dailyChecklist.autoSyncLabel')}
            value={autoSyncTasks}
            onChange={onToggleAutoSync}
          />
        </div>

        {/* Add custom checklist item */}
        <form
          onSubmit={handleSubmit}
          className="space-y-3 rounded-xl border border-border bg-bg-elevated p-4"
          data-checklist-custom-form=""
        >
          <h3 className="text-sm font-semibold text-text-primary">
            {t('dailyChecklist.addCustomTitle')}
          </h3>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-text-secondary">
                {t('dailyChecklist.customNameLabel')}
              </span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('dailyChecklist.customNamePlaceholder')}
                maxLength={60}
                className="mp-input w-full"
                data-checklist-custom-title=""
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-text-secondary">
                {t('dailyChecklist.customDescLabel')}
              </span>
              <input
                type="text"
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder={t('dailyChecklist.customDescPlaceholder')}
                maxLength={100}
                className="mp-input w-full"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-text-secondary">
                {t('dailyChecklist.customCategoryLabel')}
              </span>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as DailyChecklistCategoryId)}
                className="mp-input w-full"
              >
                {DAILY_CHECKLIST_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {t(`dailyChecklist.categories.${cat}`)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-text-secondary">
                {t('dailyChecklist.customStepsLabel')}
              </span>
              <select
                value={maxSteps}
                onChange={(e) => setMaxSteps(Number(e.target.value))}
                className="mp-input w-full"
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {t('dailyChecklist.customStepsOption', { count: n })}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-text-secondary">
                {t('dailyChecklist.customUrlLabel')}
              </span>
              <input
                type="url"
                value={externalUrl}
                onChange={(e) => {
                  setExternalUrl(e.target.value);
                  if (urlError) setUrlError(false);
                }}
                placeholder="https://..."
                className={clsx('mp-input w-full', urlError && 'border-error')}
              />
            </label>
          </div>

          {urlError && (
            <p className="text-xs text-error">{t('dailyChecklist.customUrlInvalid')}</p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!title.trim()}
              data-checklist-custom-submit=""
              className="mp-btn mp-btn-sm mp-btn-primary disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('dailyChecklist.addCustomButton')}</span>
            </button>
          </div>
        </form>

        {/* Show / hide items by category */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-text-primary">
              {t('dailyChecklist.manageVisibilityTitle')}
            </h3>
            {hiddenIds.size > 0 && (
              <button
                type="button"
                onClick={onShowAll}
                className="mp-btn mp-btn-sm mp-btn-ghost"
              >
                {t('dailyChecklist.showAllItems', { count: hiddenIds.size })}
              </button>
            )}
          </div>

          <div className="space-y-3">
            {DAILY_CHECKLIST_CATEGORIES.map((cat) => {
              const catItems = items.filter((item) => item.category === cat);
              if (catItems.length === 0 && cat !== 'neighbors') return null;
              return (
                <div
                  key={cat}
                  className="rounded-xl border border-border bg-bg-elevated p-3 space-y-2"
                >
                  <p className="text-xs font-semibold text-text-secondary">
                    {t(`dailyChecklist.categories.${cat}`)} ({catItems.length})
                  </p>
                  {catItems.length === 0 ? (
                    <p className="text-xs text-text-muted">
                      {t('dailyChecklist.noOwnedNeighborsHint')}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {catItems.map((item) => {
                        const hidden = hiddenIds.has(item.id);
                        return (
                          <div
                            key={item.id}
                            className={clsx(
                              'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs',
                              hidden
                                ? 'border-border/60 bg-bg-canvas text-text-muted'
                                : 'border-border bg-bg-panel text-text-primary',
                            )}
                          >
                            <span className={clsx('truncate', hidden && 'line-through')}>
                              {item.title}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => onToggleHidden(item.id)}
                                aria-pressed={!hidden}
                                data-checklist-visibility={item.id}
                                aria-label={t(
                                  hidden ? 'dailyChecklist.showItem' : 'dailyChecklist.hideItem',
                                  { title: item.title },
                                )}
                                className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-bg-hover text-text-secondary"
                              >
                                {hidden ? (
                                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <Eye className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                )}
                              </button>
                              {item.isCustom && (
                                <button
                                  type="button"
                                  onClick={() => onRemoveCustom(item.id)}
                                  data-checklist-delete={item.id}
                                  aria-label={t('dailyChecklist.deleteCustomItem', { title: item.title })}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-error/15 text-error"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}
