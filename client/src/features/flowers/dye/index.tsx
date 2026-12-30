import { useEffect, useState } from 'react';
import { Palette } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FlowerFamilyId, FlowerColorId } from '@/catalog/flowerHybrid';
import { DyeDetail } from './DyeDetail';
import { FlowerHairDye } from './FlowerHairDye';
import { getDyeFlower } from '@/catalog/dyeLookup';

interface Navigation {
  active: boolean;
  onOpen: () => void;
  onDetail: (family: FlowerFamilyId, color: FlowerColorId) => void;
}

// Only an explicit lookup from a detail page should replace the current search.
export function useFlowerDye({ active, onOpen, onDetail }: Navigation) {
  const { t } = useTranslation();
  const [lookup, setLookup] = useState<{ sourceId: string; revision: number } | null>(null);

  // The panel owns the edited pair. Discard its initial lookup whenever the panel unmounts.
  useEffect(() => {
    if (!active) setLookup(null);
  }, [active]);

  function renderHairDye(sourceId: string) {
    const flower = getDyeFlower(sourceId);
    if (!flower) return null;
    return <DyeDetail flower={flower} onLookup={() => {
      setLookup(previous => ({ sourceId, revision: (previous?.revision ?? 0) + 1 }));
      onOpen();
    }} />;
  }

  return {
    tab: { id: 'dye', label: t('flowerWorkbench.dye.title'), icon: Palette } as const,
    panel: <FlowerHairDye key={lookup?.revision} initialFlower={lookup?.sourceId}
      onDetail={({ family, color }) => onDetail(family, color)} />,
    renderHairDye,
  };
}
