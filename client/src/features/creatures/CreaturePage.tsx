import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';
import { CreatureWorkbenchModal } from './CreatureWorkbenchModal';

/** Opened at a creature */
export default function CreaturePage({ target, ...page }: PageProps<string>) {
  const { openPage } = useShell();
  return (
    <CreatureWorkbenchModal
      {...page}
      variant="page"
      initialCreatureId={target}
      onJumpToStarsea={(id, highlight) => openPage('starsea', { id, highlight })}
    />
  );
}
