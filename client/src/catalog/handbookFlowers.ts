import data from '@/data/handbook/flowerDetails.json';
import { FLOWER_FAMILIES, flowerKey, getAllBaseFlowerKeys, getFamilyColorTiers, getFlowerIconName, type FlowerColorId, type FlowerFamilyId } from './flowerHybrid';
import { uiLanguage } from '@/i18n';
import { handbookName } from './gameNames';
import { isletById } from './handbookStarsea';

interface FlowerDetails {
  family: FlowerFamilyId;
  sourceId: string;
  /** 花色中文名，如「白」「奶桃」 */
  color: string;
  quality: string;
  itemId: number;
  price: number;
  description: string;
  seed?: { sources?: string[]; shops?: { name: string; prices: number[]; currency: string }[] };
  uses: { diy: string[]; gifts: { love?: string[]; like?: string[] } };
  acquisition: { id: string; name: string }[];
  ruleMeta: { parents: string[] | null; sources?: string[]; confidence?: string; dispute?: string; alternatives?: string[][] }[];
}

export const flowerDetails = data.variants as unknown as Readonly<Record<string, FlowerDetails>>;
export const flowerPinyin: Readonly<Record<string, string>> = data.pinyin;
export const flowerGuide = data.guideSections;

export const flowerTargets = new Map(FLOWER_FAMILIES.flatMap(({ id: family }) =>
  getFamilyColorTiers(family).map(({ color }) => {
    const entry = getFlowerDetails(family, color);
    return [entry?.sourceId ?? flowerKey(family, color), { family, color }] as const;
  }),
));

/** What can be marked as collected, and what the record of the marks calls it (`records/marks/handbookMarks.ts`) */
export const flowerHandbook = {
  id: 'flower',
  ids: new Set([...flowerTargets.values()].map(({ family, color }) => flowerKey(family, color))),
  assumed: getAllBaseFlowerKeys(),
  renamed: { 'daisy:champagne': 'daisy:pastel_pink' },
};

/** The Chinese name flowerDetails.json is keyed by (the handbook drops 「大花」 from 大花马齿苋). */
function flowerDetailsName(family: FlowerFamilyId, color: FlowerColorId) {
  const name = getFlowerIconName(family, color);
  return family === 'portulaca' ? name.replace('大花马齿苋', '马齿苋') : name;
}

export function getFlowerDetails(family: FlowerFamilyId, color: FlowerColorId) {
  return flowerDetails[flowerDetailsName(family, color)];
}

const GLENN_SHOP = '格连商店';

/** Flowers whose seeds the 格连商店 sells: as many as needed, so their stock is never counted. */
export const SHOP_FLOWER_KEYS: ReadonlySet<string> = new Set(FLOWER_FAMILIES.flatMap(({ id: family }) =>
  getFamilyColorTiers(family)
    .filter(({ color }) => getFlowerDetails(family, color)?.seed?.shops?.some(({ name }) => name === GLENN_SHOP))
    .map(({ color }) => flowerKey(family, color)),
));

export function isShopFlower(family: FlowerFamilyId, color: FlowerColorId): boolean {
  return SHOP_FLOWER_KEYS.has(flowerKey(family, color));
}

/** The seed's item name in the 格连商店, searched in the aggregator's shop channel. */
export function shopSeedName(family: FlowerFamilyId, color: FlowerColorId): string | null {
  return isShopFlower(family, color) ? `${flowerDetailsName(family, color)}种子` : null;
}

/** Chinese-only strings in flowerDetails.json that have a `flowerWorkbench.*` translation. */
const FLOWER_TEXT_KEYS: Readonly<Record<string, string>> = {
  '中文 Wiki': 'sourceChineseWiki',
  '英文 Wiki': 'sourceEnglishWiki',
  'PetitPlanet.ink': 'sourcePetitPlanet',
  'GameNavi': 'sourceGameNavi',
  'PetitPlanetDex': 'sourcePetitPlanetDex',
  格连商店: 'seedShopGlenn',
  碎钱: 'currencyCoins',
  完成友邻事件: 'sourceNeighborEvent',
  开启禾夏星海旅行惊喜箱可能获得: 'sourceHexiaBox',
  开启塔法星海旅行惊喜箱可能获得: 'sourceTaffehBox',
  开启沐雪季星海旅行惊喜箱可能获得: 'sourceSnowBox',
};

/** The handbook data is written in Chinese, so free-form notes are only shown to Chinese UIs. */
export function readsFlowerDataText(language: string): boolean {
  return uiLanguage(language).toLowerCase().startsWith('zh');
}

/**
 * Localizes a Chinese flower data string (shop, currency, seed source). Returns undefined when the
 * UI cannot read Chinese and no translation exists, so callers can hide it instead of showing Chinese.
 */
export function localizeFlowerText(text: string, t: (key: string) => string, language: string): string | undefined {
  const key = FLOWER_TEXT_KEYS[text];
  if (key) return t(`flowerWorkbench.${key}`);
  return readsFlowerDataText(language) ? text : undefined;
}

/** Islet names come from the Starsea catalog; Vietnamese names come from viNames.json (gameta Starsea map). */
export function flowerIsletName(islet: { id: string; name: string }, language: string): string {
  const entry = isletById.get(islet.id);
  return entry ? handbookName(entry.names, language) : islet.name;
}
