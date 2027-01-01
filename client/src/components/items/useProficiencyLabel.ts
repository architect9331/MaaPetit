import { useTranslation } from 'react-i18next';
import type { ProficiencyLevel } from '@/records/cooking';

/** 熟练度档位名，和游戏里一致：待掌握 / 入门 / 掌握 / 熟练 / 完美 */
export function useProficiencyLabel() {
  const { t } = useTranslation();
  return (level: ProficiencyLevel) => t(`cookingWorkbench.proficiencyTier${level}`);
}
