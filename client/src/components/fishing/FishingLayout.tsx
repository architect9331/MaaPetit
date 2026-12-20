import { Fragment, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DndContext, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, PanelsTopLeft, RotateCcw } from 'lucide-react';
import { normalizeLayout, type Layout, type Section } from '../../utils/fishingLayout';

const storageKey = 'mp.fishing.layout.v1';

function loadLayout() {
  try { return normalizeLayout(JSON.parse(localStorage.getItem(storageKey) ?? 'null')); }
  catch { return normalizeLayout(); }
}

function LayoutRow({ id, name, visible, last, onToggle }: {
  id: Section; name: string; visible: boolean; last: boolean; onToggle: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform && { ...transform, x: 0, scaleX: 1, scaleY: 1 }), transition, zIndex: isDragging ? 1 : undefined }}
      className="relative flex items-center gap-2 rounded-lg border border-border bg-bg-canvas p-1">
      <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={name}
        className="mp-icon-btn cursor-grab touch-none">
        <GripVertical size={16} />
      </button>
      <label className="flex min-w-0 flex-1 items-center justify-between gap-2 pr-2 text-sm">
        {name}
        <input type="checkbox" checked={visible} disabled={visible && last} onChange={onToggle} className="accent-accent" />
      </label>
    </div>
  );
}

export function FishingLayout({ modules }: { modules: Record<Section, ReactNode> }) {
  const { t } = useTranslation();
  const label = (key: string) => t(`stats.fishing.panel.calendar.layout${key}`);
  const [layout, setLayout] = useState(loadLayout);
  const [editing, setEditing] = useState(false);
  const { order, hidden } = layout;
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  function save(candidate: Layout) {
    const next = normalizeLayout(candidate);
    setLayout(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { /* Keep the in-memory layout when storage is unavailable. */ }
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {editing && (
          <button type="button" className="mp-btn mp-btn-sm" onClick={() => save(normalizeLayout())}>
            <RotateCcw size={14} />{label('Reset')}
          </button>
        )}
        <button type="button" className="mp-btn mp-btn-sm" aria-expanded={editing} onClick={() => setEditing(!editing)}>
          <PanelsTopLeft size={14} />{label(editing ? 'Done' : 'Edit')}
        </button>
      </div>
      {editing && (
        <section className="mp-card shrink-0 space-y-2 p-3">
          <p className="text-xs text-text-secondary">{label('Hint')}</p>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id) return;
            save({ order: arrayMove(order, order.indexOf(active.id as Section), order.indexOf(over.id as Section)), hidden });
          }}>
            <SortableContext items={order} strategy={verticalListSortingStrategy}>
              {order.map(id => (
                <LayoutRow key={id} id={id} name={label(id[0].toUpperCase() + id.slice(1))} visible={!hidden.includes(id)}
                  last={hidden.length === order.length - 1}
                  onToggle={() => save({ order, hidden: hidden.includes(id) ? hidden.filter(x => x !== id) : [...hidden, id] })} />
              ))}
            </SortableContext>
          </DndContext>
        </section>
      )}
      {order.map(id => hidden.includes(id) ? null : <Fragment key={id}>{modules[id]}</Fragment>)}
    </>
  );
}
