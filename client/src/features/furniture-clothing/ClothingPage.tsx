import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';
import { ClothingWorkbenchModal } from './ClothingWorkbenchModal';

export default function ClothingPage(page: PageProps) {
  const { openPage, openAggregatorSearch } = useShell();
  return (
    <ClothingWorkbenchModal
      {...page}
      variant="page"
      onSearchAggregator={openAggregatorSearch}
      onJumpToNeighbor={(id) => openPage('neighbor', id)}
    />
  );
}
