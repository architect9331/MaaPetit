/**
 * How one looks through the listings that have come: by a word, in which order, and all prices of one player together. The site can search
 * and sort as well, but not in every list and in no other language; what it is asked for says the page.
 */
import type { AggregatorSource } from '@/catalog/aggregatorSource';
import { gameItemName, matchesLocalizedText } from '@/catalog/itemNames';
import {
  CHANNEL_ENDPOINT_MAP, filterAggregatorWindowItems, getItemAuthorName, getItemAuthorUid, getItemDisplayPrice, getItemLikes, getItemStarCode,
  listedAt, vegetablePrices, type AggregatorChannel, type AggregatorItem, type CropPrice,
} from '@/catalog/listing';
import { uiLanguage } from '@/i18n';
import { matchesPinyinQuery } from '@/utils/pinyinSearch';

export type LocalItemOrder = 'nameDesc' | 'likesAsc' | 'planetsAsc' | 'planetsDesc' | 'priceAsc' | 'priceDesc' | 'recent' | 'oldest' | 'name' | 'likes';
/** Sort the loaded page only; the proxy contract does not expose global sorting. */
export function sortClientItems(items: AggregatorItem[], order: LocalItemOrder): AggregatorItem[] {
  return [...items].sort((a, b) => {
    if (order === 'planetsAsc' || order === 'planetsDesc') {
      const delta = (a.seller_count ?? a.item_count ?? 0) - (b.seller_count ?? b.item_count ?? 0);
      return order === 'planetsAsc' ? delta : -delta;
    }
    if (order === 'priceAsc' || order === 'priceDesc') {
      const left = getItemDisplayPrice(a);
      const right = getItemDisplayPrice(b);
      if (left === null || right === null) return Number(left === null) - Number(right === null);
      return order === 'priceAsc' ? left - right : right - left;
    }
    if (order === 'likes' || order === 'likesAsc') {
      const delta = getItemLikes(a) - getItemLikes(b);
      return order === 'likesAsc' ? delta : -delta;
    }
    if (order === 'name' || order === 'nameDesc') {
      const delta = String(a.item_name ?? a.flower ?? a.title ?? '').localeCompare(String(b.item_name ?? b.flower ?? b.title ?? ''), uiLanguage());
      return order === 'name' ? delta : -delta;
    }
    const time = (item: AggregatorItem) => listedAt(item) ?? 0;
    return order === 'oldest' ? time(a) - time(b) : time(b) - time(a);
  });
}

/** Client-side safety filter: re-applies window guard, hidden consignments, and local search for non-search endpoints. */
export function filterClientItems(
  channel: AggregatorChannel,
  items: AggregatorItem[],
  options: {
    search?: string;
    now?: number;
    language?: string;
    source?: AggregatorSource;
  } = {},
): AggregatorItem[] {
  const endpoint = CHANNEL_ENDPOINT_MAP[channel];
  let list = items;

  if (endpoint === 'shop_items' || endpoint === 'vegetable_prices') {
    const guarded = filterAggregatorWindowItems(
      endpoint,
      { items, pagination: { page: 1, limit: items.length || 1, total: items.length } },
      options.now ?? Date.now(), options.source,
    ) as { items?: AggregatorItem[] };
    list = Array.isArray(guarded?.items) ? guarded.items : items;
  }

  const keyword = (options.search ?? '').trim();
  const language = options.language;
  const usePinyin = !language || language.toLowerCase().startsWith('zh');
  if (keyword) {
    list = list.filter((item) => {
      if (item.gameta_catalog_item && /^#?\d+$/.test(keyword)) {
        return String(item.id) === 'glenn-cat-' + keyword.replace(/^#/, '');
      }
      const parsedCropList = channel === 'vegetable_price' ? vegetablePrices(item) : [];
      const parsedCrops = parsedCropList.map((entry) => `${entry.crop}:${entry.price}`).join(' ');
      const localizedCrops = language
        ? parsedCropList.map((entry) => gameItemName(entry.crop, language)).join(' ')
        : '';
      const rawItemName = typeof item.item_name === 'string' ? item.item_name : '';
      const rawFlower = typeof item.flower === 'string' ? item.flower : '';
      const rawNotes = typeof item.notes === 'string' ? item.notes : '';
      const rawRelated = typeof item.related_name === 'string' ? item.related_name : '';
      const rawTitle = typeof item.title === 'string' ? item.title : '';
      const localizedFields = language
        ? [
          rawItemName ? gameItemName(rawItemName, language) : '',
          rawFlower ? gameItemName(rawFlower, language) : '',
          localizedCrops,
          rawNotes ? gameItemName(rawNotes, language) : '',
          rawRelated ? gameItemName(rawRelated, language) : '',
          rawTitle ? gameItemName(rawTitle, language) : '',
        ]
        : [];
      const fields = [
        rawItemName,
        ...localizedFields,
        getItemStarCode(item),
        getItemAuthorName(item),
        getItemAuthorUid(item),
        typeof item.catalog_category === 'string' ? item.catalog_category : '',
        typeof item.catalog_subcategory === 'string' ? item.catalog_subcategory : '',
        typeof item.catalog_item_type === 'string' ? item.catalog_item_type : '',
        typeof item.catalog_style === 'string' ? item.catalog_style : '',
        typeof item.catalog_colors === 'string' ? item.catalog_colors : '',
        typeof item.catalog_color === 'string' ? item.catalog_color : '',
        typeof item.catalog_materials === 'string' ? item.catalog_materials : '',
        typeof item.catalog_material === 'string' ? item.catalog_material : '',
        typeof item.catalog_quality === 'string' ? item.catalog_quality : '',
        rawFlower,
        typeof item.crops_data === 'string' ? item.crops_data : '',
        parsedCrops,
        rawRelated,
        rawTitle,
        rawNotes,
        typeof item.description === 'string' ? item.description : '',
        typeof item.content === 'string' ? item.content : '',
      ];
      if (language && fields.some((field) => matchesLocalizedText(field, keyword, language))) {
        return true;
      }
      return usePinyin && matchesPinyinQuery(keyword.toLowerCase(), ...fields);
    });
  }

  return list;
}

export interface MergedVegetablePlayer { key: string; authorName: string; authorUid: string; starCode: string; crops: CropPrice[]; items: AggregatorItem[] }
export function mergeVegetablePlayers(items: AggregatorItem[]): MergedVegetablePlayer[] {
  const groups = new Map<string, MergedVegetablePlayer>();
  for (const item of items) {
    const starCode = getItemStarCode(item);
    const key = item.author_uid ? `uid:${item.author_uid}` : starCode ? `star:${starCode}` : `item:${item.id}`;
    const group = groups.get(key) ?? { key, authorName: item.author_name ?? '', authorUid: item.author_uid ?? '', starCode, crops: [], items: [] };
    group.crops.push(...vegetablePrices(item));
    group.items.push(item); groups.set(key, group);
  }
  return [...groups.values()];
}
