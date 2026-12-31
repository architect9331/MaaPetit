import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';
import { NeighborWorkbenchModal } from './NeighborWorkbenchModal';

/** Opened at a neighbor */
export default function NeighborPage({ target, ...page }: PageProps<string>) {
  const { openPage, openAggregatorSearch } = useShell();
  return (
    <NeighborWorkbenchModal
      {...page}
      variant="page"
      initialNeighborId={target}
      onJumpToRecipe={(id) => openPage('cooking', id)}
      onJumpToStarsea={(id) => openPage('starsea', { id })}
      onSearchAggregator={openAggregatorSearch}
    />
  );
}
