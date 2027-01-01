import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';
import { StarseaWorkbenchModal } from './StarseaWorkbenchModal';

interface StarseaTarget {
  /** An islet */
  id: string;
  /** A creature, whose islets are marked on the map */
  highlight?: string;
}

export default function StarseaPage({ target, ...page }: PageProps<StarseaTarget>) {
  const { openPage } = useShell();
  return (
    <StarseaWorkbenchModal
      {...page}
      variant="page"
      initialIsletId={target?.id}
      initialHighlightCreatureId={target?.highlight}
      onJumpToCreature={(id) => openPage('creature', id)}
      onJumpToFlower={(family, color) => openPage('flower', { family, color, openDetail: true })}
      onJumpToNeighbor={(id) => openPage('neighbor', id)}
    />
  );
}
