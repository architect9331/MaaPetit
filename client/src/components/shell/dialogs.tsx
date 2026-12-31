import { lazy } from 'react';

/**
 * What of one page can be shown above another one. No page uses anything of the others, so whoever wants to show a creature above his own takes it from here, as the shell
 * takes the pages from `pages.tsx`. It is loaded when it is shown the first time. To go over to the other page there is `openPage` of `useShell`.
 */
export const CreatureDialog = lazy(() => import('@/features/creatures/CreatureWorkbenchModal').then((module) => ({ default: module.CreatureWorkbenchModal })));
