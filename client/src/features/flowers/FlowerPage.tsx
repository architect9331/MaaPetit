import { FlowerWorkbenchModal } from './FlowerWorkbenchModal';
import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';
import type { FlowerColorId, FlowerFamilyId } from '@/catalog/flowerHybrid';

interface FlowerTarget {
  family: FlowerFamilyId;
  color: FlowerColorId;
  /** Show its card, too, and not only the list that it is in */
  openDetail?: boolean;
}

export default function FlowerPage({ target, ...page }: PageProps<FlowerTarget>) {
  const { openPage, openAggregatorSearch } = useShell();
  return (
    <FlowerWorkbenchModal
      {...page}
      variant="page"
      initialTarget={target}
      onSearchAggregator={openAggregatorSearch}
      onJumpToNeighbor={(id) => openPage('neighbor', id)}
      onJumpToStarsea={(id) => openPage('starsea', { id })}
    />
  );
}
