import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  BookOpenCheck,
  CalendarDays,
  Check,
  ChevronRight,
  GripVertical,
  NotebookPen,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { generateId } from '@/stores/helpers';
import { ConfirmDialog } from './ConfirmDialog';
import { DialogFrame } from './ui/DialogFrame';
import {
  JOURNAL_CATEGORIES,
  JOURNAL_TEMPLATES,
  resolveJournalText,
  type JournalCategory,
  type JournalTemplate,
} from './journal/journalTemplates';
import {
  countJournalDone,
  createJournalEntry,
  isJournalEntryDone,
  journalPeriodKey,
  loadJournalState,
  nextJournalDailyReset,
  nextJournalWeeklyReset,
  saveJournalEntries,
  type JournalEntry,
  type JournalScope,
} from '@/services/journalService';

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

function templateToEntry(template: JournalTemplate, language: string): JournalEntry {
  return createJournalEntry({
    id: generateId(),
    title: resolveJournalText(template.title, language),
    note: resolveJournalText(template.note, language),
    scope: template.scope,
  });
}

interface DraftState {
  id?: string;
  scope: JournalScope;
  title: string;
  note: string;
}

function ProgressRing({ percent, caption }: { percent: number; caption: string }) {
  const radius = 20;
  const circumference = 2 * Math.PI * radius;
  return (
    <div className="flex flex-col items-center gap-1 shrink-0">
      <div className="relative w-14 h-14">
        <svg viewBox="0 0 48 48" className="w-full h-full -rotate-90" aria-hidden="true">
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.18}
            strokeWidth="4"
          />
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={`${(circumference * percent) / 100} ${circumference}`}
            className="transition-[stroke-dasharray] duration-300"
          />
        </svg>
        <span className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold tabular-nums text-text-primary">
          {percent}%
        </span>
      </div>
      <span className="text-[11px] text-text-muted">{caption}</span>
    </div>
  );
}

interface JournalRowProps {
  entry: JournalEntry;
  done: boolean;
  manageMode: boolean;
  selected: boolean;
  onToggle: (entry: JournalEntry) => void;
  onDelete: (entry: JournalEntry) => void;
  onSelect: (entry: JournalEntry) => void;
  onEdit: (entry: JournalEntry) => void;
}

function JournalRow({
  entry,
  done,
  manageMode,
  selected,
  onToggle,
  onDelete,
  onSelect,
  onEdit,
}: JournalRowProps) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: entry.id,
  });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={clsx(
        'group flex items-start gap-3 px-4 py-3 border-b border-dashed border-border last:border-b-0 select-none',
        isDragging
          ? 'relative z-10 rounded-[8px] bg-bg-panel shadow-[var(--mp-shadow-popover)]'
          : selected
            ? 'bg-[var(--mp-accent-soft)] transition-colors'
            : 'bg-bg-elevated hover:bg-bg-hover/70 transition-colors',
      )}
      {...listeners}
    >
      {manageMode ? (
        <button
          type="button"
          aria-label={t('journal.selectEntry')}
          aria-pressed={selected}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onSelect(entry)}
          className={clsx(
            'mt-0.5 w-4 h-4 shrink-0 rounded-[4px] border inline-flex items-center justify-center transition-colors',
            selected
              ? 'bg-accent border-accent text-on-accent'
              : 'border-border-strong text-transparent hover:border-accent',
          )}
        >
          <Check className="w-2.5 h-2.5 stroke-[3]" />
        </button>
      ) : (
        <button
          type="button"
          aria-label={done ? t('journal.markUndone') : t('journal.markDone')}
          aria-pressed={done}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onToggle(entry)}
          className={clsx(
            'mt-0.5 w-5 h-5 shrink-0 rounded-full border inline-flex items-center justify-center transition-colors',
            done
              ? 'bg-accent border-accent text-on-accent'
              : 'border-border-strong text-transparent hover:border-accent',
          )}
        >
          <Check className="w-3 h-3 stroke-[3]" />
        </button>
      )}

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={clsx(
              'text-[13px] font-medium truncate',
              done ? 'text-text-muted line-through' : 'text-text-primary',
            )}
          >
            {entry.title}
          </span>
        </div>
        {entry.note && (
          <p className="mt-0.5 text-[12px] leading-5 text-text-muted line-clamp-2">{entry.note}</p>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          aria-label={t('journal.edit')}
          title={t('journal.edit')}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onEdit(entry)}
          className={clsx(
            'p-1 rounded-[6px] text-text-muted hover:text-accent hover:bg-accent/10 transition',
            manageMode ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
          )}
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label={t('journal.delete')}
          title={t('journal.delete')}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onDelete(entry)}
          className={clsx(
            'p-1 rounded-[6px] text-text-muted hover:text-error hover:bg-error/10 transition',
            manageMode ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
          )}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
        <GripVertical
          {...attributes}
          className="w-3.5 h-3.5 text-text-muted opacity-40 group-hover:opacity-70 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent rounded-[3px]"
        />
      </div>
    </div>
  );
}

export default function JournalPage() {
  const { t, i18n } = useTranslation();
  const [entries, setEntries] = useState<JournalEntry[]>(() => {
    const snapshot = loadJournalState();
    if (snapshot.initialized) return snapshot.entries;
    // 首次进入本机尚未初始化：直接用手账簿模板预填每日/每周事项
    return JOURNAL_TEMPLATES.filter((template) => template.default).map((template) =>
      templateToEntry(template, i18n.language),
    );
  });
  const [now, setNow] = useState(() => Date.now());
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [handbookOpen, setHandbookOpen] = useState(false);
  const [handbookSelection, setHandbookSelection] = useState<string[]>([]);
  const [pendingDelete, setPendingDelete] = useState<JournalEntry | null>(null);
  const [manageScope, setManageScope] = useState<JournalScope | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [libraryCategory, setLibraryCategory] = useState<'all' | JournalCategory>('all');

  useEffect(() => {
    saveJournalEntries(entries);
  }, [entries]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const daily = useMemo(() => entries.filter((entry) => entry.scope === 'daily'), [entries]);
  const weekly = useMemo(() => entries.filter((entry) => entry.scope === 'weekly'), [entries]);
  const dailyCount = countJournalDone(entries, 'daily', now);
  const weeklyCount = countJournalDone(entries, 'weekly', now);
  const existingTitles = useMemo(() => new Set(entries.map((entry) => entry.title)), [entries]);
  const libraryTemplates = useMemo(
    () =>
      libraryCategory === 'all'
        ? JOURNAL_TEMPLATES
        : JOURNAL_TEMPLATES.filter((template) => template.category === libraryCategory),
    [libraryCategory],
  );

  const journalDate = new Date(now - 6 * 3_600_000);
  const dateLabel = t('journal.dateLabel', {
    month: journalDate.getMonth() + 1,
    day: journalDate.getDate(),
    weekday: t(`journal.weekdays.${WEEKDAY_KEYS[journalDate.getDay()]}`),
  });
  const dailyCountdown = (() => {
    const totalMinutes = Math.max(0, Math.floor((nextJournalDailyReset(now) - now) / 60_000));
    return t('journal.countdown', {
      hours: Math.floor(totalMinutes / 60),
      minutes: totalMinutes % 60,
    });
  })();
  const weeklyResetDays = Math.max(
    1,
    Math.ceil((nextJournalWeeklyReset(now) - now) / 86_400_000),
  );

  const toggleEntry = (entry: JournalEntry) => {
    setEntries((prev) =>
      prev.map((item) =>
        item.id === entry.id
          ? {
              ...item,
              doneKey: isJournalEntryDone(item, now) ? null : journalPeriodKey(item.scope, now),
            }
          : item,
      ),
    );
  };

  const handleDragEnd = (scope: JournalScope) => (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setEntries((prev) => {
      const scoped = prev.filter((entry) => entry.scope === scope);
      const from = scoped.findIndex((entry) => entry.id === active.id);
      const to = scoped.findIndex((entry) => entry.id === over.id);
      if (from < 0 || to < 0) return prev;
      const reordered = [...scoped];
      const [moved] = reordered.splice(from, 1);
      reordered.splice(to, 0, moved);
      let cursor = 0;
      return prev.map((entry) => (entry.scope === scope ? reordered[cursor++] : entry));
    });
  };

  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const openDraft = (scope: JournalScope) => {
    setTemplatePickerOpen(false);
    setDraft({ scope, title: '', note: '' });
  };

  const openEdit = (entry: JournalEntry) => {
    setTemplatePickerOpen(false);
    setDraft({
      id: entry.id,
      scope: entry.scope,
      title: entry.title,
      note: entry.note,
    });
  };

  const saveDraft = () => {
    if (!draft || !draft.title.trim()) return;
    if (draft.id) {
      const editedId = draft.id;
      setEntries((prev) =>
        prev.map((entry) =>
          entry.id === editedId
            ? {
                ...entry,
                title: draft.title.trim(),
                note: draft.note.trim(),
                scope: draft.scope,
              }
            : entry,
        ),
      );
    } else {
      setEntries((prev) => [
        ...prev,
        createJournalEntry({
          id: generateId(),
          title: draft.title,
          note: draft.note,
          scope: draft.scope,
        }),
      ]);
    }
    setDraft(null);
  };

  const toggleSelected = (entry: JournalEntry) =>
    setSelectedIds((prev) =>
      prev.includes(entry.id) ? prev.filter((id) => id !== entry.id) : [...prev, entry.id],
    );

  const allSelected =
    manageScope !== null &&
    entries.some((entry) => entry.scope === manageScope) &&
    selectedIds.length === entries.filter((entry) => entry.scope === manageScope).length;

  const toggleSelectAll = () => {
    if (manageScope === null) return;
    setSelectedIds(
      allSelected
        ? []
        : entries.filter((entry) => entry.scope === manageScope).map((entry) => entry.id),
    );
  };

  const toggleManageScope = (scope: JournalScope) => {
    setManageScope((prev) => (prev === scope ? null : scope));
    setSelectedIds([]);
  };

  const deleteSelected = () => {
    setEntries((prev) => prev.filter((entry) => !selectedIds.includes(entry.id)));
    setSelectedIds([]);
    setBatchDeleteOpen(false);
  };

  const addFromHandbook = () => {
    const chosen = JOURNAL_TEMPLATES.filter((template) =>
      handbookSelection.includes(template.id),
    );
    if (chosen.length > 0) {
      setEntries((prev) => {
        const existingTitles = new Set(prev.map((entry) => entry.title));
        const additions = chosen
          .map((template) => templateToEntry(template, i18n.language))
          .filter((entry) => !existingTitles.has(entry.title));
        return [...prev, ...additions];
      });
    }
    setHandbookSelection([]);
    setHandbookOpen(false);
  };

  const renderSection = (scope: JournalScope) => {
    const scoped = scope === 'daily' ? daily : weekly;
    const count = scope === 'daily' ? dailyCount : weeklyCount;
    const remaining = Math.max(0, count.total - count.done);
    const templates = JOURNAL_TEMPLATES.filter(
      (template) =>
        template.scope === scope &&
        !scoped.some((entry) => entry.title === resolveJournalText(template.title, i18n.language)),
    );

    return (
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-2 min-w-0">
            <h2 className="text-[14px] font-semibold text-text-primary">
              {t(scope === 'daily' ? 'journal.dailyTitle' : 'journal.weeklyTitle')}
            </h2>
            <span className="text-[12px] font-medium text-text-secondary tabular-nums">
              {count.done}/{count.total}
            </span>
            <span className="text-[11px] text-text-muted">
              {scope === 'daily'
                ? t('journal.dailyRemaining', { count: remaining })
                : t('journal.weeklyMeta', { days: weeklyResetDays })}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => openDraft(scope)}>
              <Plus className="w-3.5 h-3.5" />
              <span>{t('journal.add')}</span>
            </button>
            <button
              type="button"
              className={clsx('mp-btn mp-btn-sm', manageScope === scope && 'text-accent')}
              aria-pressed={manageScope === scope}
              onClick={() => toggleManageScope(scope)}
            >
              {manageScope === scope ? t('journal.manageDone') : t('journal.manage')}
            </button>
          </div>
        </div>

        <div className="rounded-[10px] border border-border bg-bg-elevated overflow-hidden">
          {scoped.length === 0 ? (
            <div className="px-4 py-9 text-center">
              <p className="text-[13px] font-medium text-text-primary">{t('journal.emptyTitle')}</p>
              <p className="mt-1 text-[12px] text-text-muted">{t('journal.emptyHint')}</p>
              {templates.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                  {templates.slice(0, 3).map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      className="h-7 px-2.5 rounded-full border border-border bg-bg-panel text-[11px] text-text-secondary hover:border-accent hover:text-accent transition-colors"
                      onClick={() =>
                        setEntries((prev) => [...prev, templateToEntry(template, i18n.language)])
                      }
                    >
                      + {resolveJournalText(template.title, i18n.language)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd(scope)}
            >
              <SortableContext
                items={scoped.map((entry) => entry.id)}
                strategy={verticalListSortingStrategy}
              >
                {scoped.map((entry) => (
                  <JournalRow
                    key={entry.id}
                    entry={entry}
                    done={isJournalEntryDone(entry, now)}
                    manageMode={manageScope === entry.scope}
                    selected={selectedIds.includes(entry.id)}
                    onToggle={toggleEntry}
                    onDelete={setPendingDelete}
                    onSelect={toggleSelected}
                    onEdit={openEdit}
                  />
                ))}
              </SortableContext>
            </DndContext>
          )}
        </div>
      </section>
    );
  };

  const draftTemplates = draft
    ? JOURNAL_TEMPLATES.filter((template) => template.scope === draft.scope)
    : [];

  return (
    <section
      className="flex-1 min-h-0 flex flex-col w-full bg-bg-canvas text-text-primary overflow-hidden"
      aria-label={t('journal.title')}
      data-testid="journal-page"
    >
      <header className="mp-page-header">
        <div className="mp-page-header-left">
          <span className="inline-flex items-center gap-2 text-[14px] font-semibold text-text-primary">
            <NotebookPen className="w-4 h-4 text-accent" aria-hidden="true" />
            {t('journal.title')}
          </span>
          <span className="text-[12px] text-text-muted">{dateLabel}</span>
        </div>
        <div className="mp-page-header-right">
          <button
            type="button"
            className="mp-btn mp-btn-sm"
            onClick={() => {
              setHandbookSelection([]);
              setHandbookOpen(true);
            }}
          >
            <BookOpenCheck className="w-3.5 h-3.5" />
            <span>{t('journal.handbook')}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
        <div className="mx-auto w-full max-w-[860px] flex flex-col gap-4">
          <div
            className="rounded-[12px] border border-[var(--mp-hero-border)] px-4 py-3.5 flex items-center gap-4"
            style={{ background: 'var(--mp-hero-bg)' }}
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 text-[12px] text-text-secondary">
                <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{dateLabel}</span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-[24px] leading-8 font-semibold text-text-primary tabular-nums">
                  {t('journal.todayProgress', { done: dailyCount.done, total: dailyCount.total })}
                </span>
              </div>
              <p className="mt-0.5 text-[12px] text-text-secondary tabular-nums">
                {dailyCountdown} · {t('journal.dailyResetHint')}
              </p>
            </div>
            <ProgressRing
              percent={
                dailyCount.total === 0
                  ? 0
                  : Math.round((dailyCount.done / dailyCount.total) * 100)
              }
              caption={t('journal.doneLabel')}
            />
          </div>

          {renderSection('daily')}
          {renderSection('weekly')}

          <p className="pb-2 text-center text-[11px] text-text-muted">{t('journal.footerHint')}</p>
        </div>
      </div>

      {manageScope !== null && (
        <div className="shrink-0 flex items-center gap-3 border-t border-border bg-bg-panel px-6 py-2.5">
          <span className="text-[12px] text-text-secondary tabular-nums">
            {t('journal.selectedCount', { n: selectedIds.length })}
          </span>
          <button type="button" className="mp-btn mp-btn-sm" onClick={toggleSelectAll}>
            {allSelected ? t('journal.clearSelection') : t('journal.selectAll')}
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="mp-btn mp-btn-sm mp-btn-danger"
            disabled={selectedIds.length === 0}
            onClick={() => setBatchDeleteOpen(true)}
          >
            {t('journal.deleteSelected')}
          </button>
        </div>
      )}

      <DialogFrame
        open={draft !== null}
        onClose={() => setDraft(null)}
        title={
          draft?.id
            ? t('journal.editTitle')
            : draft
              ? t('journal.addTitle', {
                  scope: t(
                    draft.scope === 'daily' ? 'journal.scopeDaily' : 'journal.scopeWeekly',
                  ),
                })
              : ''
        }
        width={460}
        footer={
          <>
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => setDraft(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="mp-btn mp-btn-sm mp-btn-primary"
              disabled={!draft || !draft.title.trim()}
              onClick={saveDraft}
            >
              {t('journal.save')}
            </button>
          </>
        }
      >
        {draft && (
          <div className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-[12px] font-medium text-text-secondary">
                {t('journal.nameLabel')}
              </span>
              <input
                value={draft.title}
                autoFocus
                maxLength={60}
                placeholder={t('journal.namePlaceholder')}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-bg-elevated text-[13px] text-text-primary focus:outline-none focus:border-accent"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-[12px] font-medium text-text-secondary">
                {t('journal.noteLabel')}
              </span>
              <input
                value={draft.note}
                maxLength={120}
                placeholder={t('journal.notePlaceholder')}
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-bg-elevated text-[13px] text-text-primary focus:outline-none focus:border-accent"
              />
            </label>

            <div className="space-y-1.5">
              <span className="text-[12px] font-medium text-text-secondary">
                {t('journal.scopeLabel')}
              </span>
              <div className="mp-segmented">
                {(['daily', 'weekly'] as const).map((scope) => (
                  <button
                    key={scope}
                    type="button"
                    className={clsx('mp-segmented-item', draft.scope === scope && 'is-active')}
                    onClick={() => setDraft({ ...draft, scope })}
                  >
                    {t(scope === 'daily' ? 'journal.scopeDaily' : 'journal.scopeWeekly')}
                  </button>
                ))}
              </div>
            </div>

            {draftTemplates.length > 0 && (
              <div className="pt-1 border-t border-border">
                <button
                  type="button"
                  className="w-full flex items-center gap-1.5 text-[12px] font-medium text-text-secondary hover:text-text-primary transition-colors"
                  aria-expanded={templatePickerOpen}
                  onClick={() => setTemplatePickerOpen((prev) => !prev)}
                >
                  <ChevronRight
                    className={clsx(
                      'w-3.5 h-3.5 transition-transform',
                      templatePickerOpen && 'rotate-90',
                    )}
                  />
                  <span>{t('journal.fromTemplate')}</span>
                  <span className="text-[11px] text-text-muted tabular-nums">
                    {draftTemplates.length}
                  </span>
                </button>
                {templatePickerOpen && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {draftTemplates.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      className="h-7 px-2.5 rounded-full border border-border bg-bg-panel text-[11px] text-text-secondary hover:border-accent hover:text-accent transition-colors"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          title: resolveJournalText(template.title, i18n.language),
                          note: resolveJournalText(template.note, i18n.language),
                        })
                      }
                    >
                      {resolveJournalText(template.title, i18n.language)}
                    </button>
                  ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </DialogFrame>

      <DialogFrame
        open={handbookOpen}
        onClose={() => setHandbookOpen(false)}
        title={t('journal.handbookTitle')}
        description={t('journal.handbookHint')}
        width={520}
        footer={
          <>
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => setHandbookOpen(false)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="mp-btn mp-btn-sm mp-btn-primary"
              disabled={handbookSelection.length === 0}
              onClick={addFromHandbook}
            >
              {t('journal.handbookAddSelected', { count: handbookSelection.length })}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <div role="tablist" aria-label={t('journal.categoryLabel')} className="flex flex-wrap gap-1.5">
            {(['all', ...JOURNAL_CATEGORIES] as const).map((category) => {
              const active = libraryCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={clsx(
                    'h-7 px-3 rounded-full border text-[12px] transition-colors',
                    active
                      ? 'border-accent bg-[var(--mp-accent-soft)] text-accent font-semibold'
                      : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary',
                  )}
                  onClick={() => setLibraryCategory(category)}
                >
                  {t(`journal.categories.${category}`)}
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            {libraryTemplates.map((template) => {
              const title = resolveJournalText(template.title, i18n.language);
              const added = existingTitles.has(title);
              const selected = handbookSelection.includes(template.id);
              return (
                <button
                  key={template.id}
                  type="button"
                  disabled={added}
                  onClick={() =>
                    setHandbookSelection((prev) =>
                      prev.includes(template.id)
                        ? prev.filter((id) => id !== template.id)
                        : [...prev, template.id],
                    )
                  }
                  className={clsx(
                    'w-full flex items-start gap-2.5 px-3 py-2 rounded-[10px] border text-left transition-colors',
                    added
                      ? 'border-border bg-bg-panel cursor-not-allowed'
                      : selected
                        ? 'border-[var(--mp-selected-border)] bg-[var(--mp-accent-soft)]'
                        : 'border-border bg-bg-elevated hover:bg-bg-hover',
                  )}
                >
                  <span
                    className={clsx(
                      'mt-0.5 w-4 h-4 shrink-0 rounded-[4px] border inline-flex items-center justify-center',
                      selected || added
                        ? 'bg-accent border-accent text-on-accent'
                        : 'border-border-strong text-transparent',
                    )}
                  >
                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="text-[13px] font-medium text-text-primary truncate">
                        {title}
                      </span>
                      <span
                        className="shrink-0 inline-flex items-center h-5 px-1.5 rounded-[4px] border text-[11px] font-medium"
                        style={{
                          color: template.scope === 'daily' ? '#5f9a35' : '#4f8fd6',
                          borderColor: template.scope === 'daily' ? '#5f9a3555' : '#4f8fd655',
                          backgroundColor: template.scope === 'daily' ? '#5f9a3516' : '#4f8fd616',
                        }}
                      >
                        {t(template.scope === 'daily' ? 'journal.scopeDaily' : 'journal.scopeWeekly')}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-[12px] leading-5 text-text-muted line-clamp-2">
                      {resolveJournalText(template.note, i18n.language)}
                    </span>
                  </span>
                  {added && (
                    <span className="shrink-0 mt-0.5 inline-flex items-center justify-center h-7 px-3 rounded-[14px] text-[12px] font-medium bg-[var(--mp-accent-soft)] text-accent">
                      {t('journal.handbookAdded')}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </DialogFrame>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t('journal.deleteConfirmTitle')}
        message={t('journal.deleteConfirmMessage', { name: pendingDelete?.title ?? '' })}
        confirmText={t('common.delete')}
        cancelText={t('common.cancel')}
        destructive
        onConfirm={() => {
          if (pendingDelete) {
            setEntries((prev) => prev.filter((entry) => entry.id !== pendingDelete.id));
          }
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        title={t('journal.deleteSelectedTitle')}
        message={t('journal.deleteSelectedMessage', { n: selectedIds.length })}
        confirmText={t('common.delete')}
        cancelText={t('common.cancel')}
        destructive
        onConfirm={deleteSelected}
        onCancel={() => setBatchDeleteOpen(false)}
      />
    </section>
  );
}
