import { CropWorkbenchModal, type CropWorkbenchTab } from './CropWorkbenchModal';
import type { PageProps } from '@/components/shell/pages';
import { useShell } from '@/components/shell/ShellContext';

/** Opened at one of its tabs */
export default function CropPage({ target, ...page }: PageProps<CropWorkbenchTab>) {
  const { openPage } = useShell();
  return (
    <CropWorkbenchModal
      {...page}
      variant="page"
      initialTab={target ?? 'handbook'}
      onJumpToFlower={(family, color) => openPage('flower', { family, color, openDetail: true })}
      onJumpToRecipe={(id) => openPage('cooking', id)}
    />
  );
}
