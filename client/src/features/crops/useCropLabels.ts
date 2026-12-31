import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { localizedItemName } from '@/catalog/gameNames';
import { cropDetails } from '@/catalog/handbookCrops';
import type { CropDef } from '@/catalog/cropPlanting';

export function useCropLabels() {
  const { t, i18n } = useTranslation();
  const lang = uiLanguage(i18n.language);
  const cropName = (crop: CropDef) => localizedItemName(crop.name, cropDetails[crop.seedId]?.enName, lang);
  const cycleTextFor = (crop: CropDef) => crop.singleDay
    ? t('cropWorkbench.singleDayCrop')
    : t('cropWorkbench.multiDayCrop', { rounds: crop.rounds });
  return { t, lang, cropName, cycleTextFor };
}
