import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';

import type { AccentInfo, CustomAccent } from '@/themes';
import { AccentOrb, AddAccentOrb, type OrbMode } from './AccentOrb';

export interface AccentOrbGridProps {
  accents: AccentInfo[];
  customAccents: CustomAccent[];
  selected: string;
  mode: OrbMode;
  onSelect: (name: string) => void;
  onAdd: () => void;
  onEdit: (accent: CustomAccent) => void;
  onDelete: (id: string) => void;
  onReorder: (oldIndex: number, newIndex: number) => void;
}

interface SortableAccentOrbProps {
  accent: AccentInfo;
  customAccent: CustomAccent;
  mode: OrbMode;
  selected: boolean;
  tabIndex: number;
  onSelect: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

/** A custom accent orb that can be dragged to reorder the custom half of the grid. */
function SortableAccentOrb({ customAccent, ...props }: SortableAccentOrbProps) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: customAccent.id,
  });
  return (
    <AccentOrb
      {...props}
      dragging={isDragging}
      dragHandle={{
        setNodeRef,
        listeners,
        transform: CSS.Transform.toString(transform),
        transition,
      }}
    />
  );
}

/**
 * Every accent at once, built-in colours first and custom ones after them.
 *
 * Keyboard follows a radio group: one tab stop, arrows move the focus ring, Enter or Space
 * applies. Left/Right walk the reading order; Up/Down jump by rendered row so a two-row
 * grid does not feel transposed.
 */
export function AccentOrbGrid({
  accents,
  customAccents,
  selected,
  mode,
  onSelect,
  onAdd,
  onEdit,
  onDelete,
  onReorder,
}: AccentOrbGridProps) {
  const { t } = useTranslation();
  const gridRef = useRef<HTMLDivElement>(null);
  /** Name of the orb that last owned the roving focus, independent of list positions. */
  const [activeName, setActiveName] = useState<string | null>(null);

  const activeStillPresent =
    activeName !== null && accents.some((accent) => String(accent.name) === activeName);
  const selectedStillPresent = accents.some((accent) => accent.name === selected);
  const tabStopName = activeStillPresent
    ? activeName
    : selectedStillPresent
      ? String(selected)
      : accents[0]
        ? String(accents[0].name)
        : null;

  const customByName = useMemo(() => {
    const map = new Map<string, CustomAccent>();
    for (const accent of customAccents) map.set(String(accent.name), accent);
    return map;
  }, [customAccents]);

  const customIds = useMemo(() => customAccents.map((accent) => accent.id), [customAccents]);

  // Pointer and touch only: dnd-kit's keyboard sensor binds the arrow keys to dragging,
  // which collides with the radiogroup navigation above.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 240, tolerance: 6 } }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const oldIndex = customAccents.findIndex((accent) => accent.id === active.id);
      const newIndex = customAccents.findIndex((accent) => accent.id === over.id);
      if (oldIndex < 0 || newIndex < 0) return;
      onReorder(oldIndex, newIndex);
    },
    [customAccents, onReorder],
  );

  /** Columns are read from the rendered layout so Up/Down stay correct at any width. */
  const columnCount = () => {
    const cells = gridRef.current?.querySelectorAll('.mp-accent-orb-cell');
    if (!cells || cells.length < 2) return 1;
    const firstTop = (cells[0] as HTMLElement).offsetTop;
    for (let index = 1; index < cells.length; index += 1) {
      if ((cells[index] as HTMLElement).offsetTop !== firstTop) return index;
    }
    return cells.length;
  };

  const focusOrb = (index: number) => {
    if (accents.length === 0) return;
    const target = Math.max(0, Math.min(index, accents.length - 1));
    setActiveName(String(accents[target].name));
    gridRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[target]?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
    const step = columnCount();
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        focusOrb(index + 1);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        focusOrb(index - 1);
        break;
      case 'ArrowDown':
        event.preventDefault();
        focusOrb(index + step);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusOrb(index - step);
        break;
      case 'Home':
        event.preventDefault();
        focusOrb(0);
        break;
      case 'End':
        event.preventDefault();
        focusOrb(accents.length - 1);
        break;
      default:
        break;
    }
  };

  return (
    <div
      ref={gridRef}
      className="mp-accent-grid"
    >
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <div
          role="radiogroup"
          aria-label={t('settings.accentColor', '强调色')}
          className="mp-accent-radiogroup"
        >
          <SortableContext items={customIds} strategy={rectSortingStrategy}>
            {accents.map((accent, index) => {
              const custom = accent.isCustom ? customByName.get(String(accent.name)) : undefined;
              const shared = {
                accent,
                mode,
                selected: accent.name === selected,
                tabIndex: String(accent.name) === tabStopName ? 0 : -1,
                onSelect: () => {
                  // Keep the tab stop on the orb the user just used.
                  setActiveName(String(accent.name));
                  onSelect(String(accent.name));
                },
                onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => handleKeyDown(event, index),
              };
              return custom ? (
                <SortableAccentOrb
                  key={custom.id}
                  customAccent={custom}
                  onEdit={() => onEdit(custom)}
                  onDelete={() => onDelete(custom.id)}
                  {...shared}
                />
              ) : (
                <AccentOrb key={accent.name} {...shared} />
              );
            })}
          </SortableContext>
        </div>
      </DndContext>
      <AddAccentOrb onClick={onAdd} />
    </div>
  );
}
