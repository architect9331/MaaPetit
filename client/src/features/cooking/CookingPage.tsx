import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';
import { CookingWorkbenchModal } from './CookingWorkbenchModal';

/** Opened at a recipe */
export default function CookingPage({ target, ...page }: PageProps<string>) {
  const { openPage } = useShell();
  return (
    <CookingWorkbenchModal
      {...page}
      variant="page"
      initialRecipeId={target}
      onJumpToNeighbor={(id) => openPage('neighbor', id)}
    />
  );
}
