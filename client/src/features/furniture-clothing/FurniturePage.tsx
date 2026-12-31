import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';
import { FurnitureWorkbenchModal } from './FurnitureWorkbenchModal';

export default function FurniturePage(page: PageProps) {
  const { openPage, openAggregatorSearch } = useShell();
  return (
    <FurnitureWorkbenchModal
      {...page}
      variant="page"
      onSearchAggregator={openAggregatorSearch}
      onJumpToNeighbor={(id) => openPage('neighbor', id)}
    />
  );
}
