/** 服饰图鉴的资料。资料里的 16 个部位分成四大类，名字见 handbook.living.groups */
import data from '@/data/handbook/clothing.json';
import { createLivingCatalog, type LivingCatalog, type LivingCatalogData, type LivingGroup } from './livingCatalog';

export const CLOTHING_GROUPS: readonly LivingGroup[] = [
  { id: 'wear', kinds: ['tops', 'bottoms', 'one-pieces', 'footwear', 'socks'] },
  {
    id: 'accessories',
    kinds: ['headwear', 'face-accessories', 'ear-accessories', 'hand-accessories', 'back-accessories', 'handhelds'],
  },
  { id: 'looks', kinds: ['hairstyle', 'eyes', 'brows', 'skin-tone'] },
  { id: 'tools', kinds: ['tools'] },
];

function createClothingCatalog(raw: LivingCatalogData): LivingCatalog {
  return createLivingCatalog('clothing', raw, CLOTHING_GROUPS);
}

export const clothingCatalog = createClothingCatalog(data as unknown as LivingCatalogData);
