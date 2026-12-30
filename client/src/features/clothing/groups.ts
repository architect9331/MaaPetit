/** 服饰四大类与 16 个部位的映射。 */
import type { LivingGroup } from '@/utils/livingCatalog';

export const CLOTHING_GROUPS: readonly LivingGroup[] = [
  { id: 'wear', kinds: ['tops', 'bottoms', 'one-pieces', 'footwear', 'socks'] },
  {
    id: 'accessories',
    kinds: ['headwear', 'face-accessories', 'ear-accessories', 'hand-accessories', 'back-accessories', 'handhelds'],
  },
  { id: 'looks', kinds: ['hairstyle', 'eyes', 'brows', 'skin-tone'] },
  { id: 'tools', kinds: ['tools'] },
];
