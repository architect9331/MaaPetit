import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FlowerFamilyId } from '@/catalog/flowerHybrid';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Flower2, Tags } from 'lucide-react';
import { labelSnapshot, onLabels, type LabelSnapshot } from '@/services/itemLabels';

const Panel = lazy(() => import('./ItemLabelPanel'));

export default function ItemLabelStatus() {
  const current = useSyncExternalStore(onLabels, labelSnapshot);
  return current && <Status data={current} />;
}

function Status({ data }: { data: LabelSnapshot }) {
  const [open, setOpen] = useState(data.toggle % 2 !== 0);
  const [family, setFamily] = useState<FlowerFamilyId>('daisy');
  const last = useRef(data.toggle);
  const { t } = useTranslation();
  useEffect(() => {
    if ((data.toggle - last.current) % 2 !== 0) setOpen(value => !value);
    last.current = data.toggle;
  }, [data.toggle]);
  const Icon = data.stock ? Flower2 : Tags;
  const title = t(
    data.stock
      ? 'residentAssist.features.AssistFlowerPairs.label'
      : 'residentAssist.features.AssistItemLabels.label',
  );
  return (
    <aside
      className="fixed bottom-4 right-5 z-40 flex max-w-[calc(100vw-40px)] flex-col items-end gap-2 text-text-primary"
      aria-label={title}
      onKeyDown={e => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      {open && (
        <Suspense fallback={null}>
          <Panel data={data} family={family} setFamily={setFamily} />
        </Suspense>
      )}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-2 rounded-full border border-border bg-bg-primary px-3 py-2 text-sm font-medium shadow-md hover:bg-bg-secondary"
      >
        <Icon size={16} className="text-accent" />
        {title}
        {data.stock && <kbd className="text-xs text-text-secondary">Ctrl+D</kbd>}
        <ChevronDown size={15} className={open ? '' : 'rotate-180'} />
      </button>
    </aside>
  );
}
