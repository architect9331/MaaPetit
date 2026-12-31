/** Which of the forms can be sent as they are, and what is wrong with one that cannot. The service (`normalizeAggregatorMutation`) and the host look at it once more */
import { getCropPriceRange, isValidCropPrice } from '@/catalog/listing';
import { isValidStarCode, normalizeStarCode } from '@/catalog/starCode';
import type { VegetableRowInput } from '@/records/aggregator';
import { isValidGameUid } from '@/utils/uid';
import { splitShopItemNames } from './shopNames';

export interface ValidationIssue {
  field: string;
  code:
    | 'invalid_star_code'
    | 'invalid_uid'
    | 'name_too_long'
    | 'items_empty'
    | 'items_too_many'
    | 'item_name_invalid'
    | 'item_count_invalid'
    | 'crop_required'
    | 'price_out_of_range'
    | 'flower_required';
  detail?: string;
}

export function validateIdentityInput(input: {
  starCode: string;
  authorName: string;
  authorUid: string;
  requireStarCode?: boolean;
}): ValidationIssue | null {
  const code = normalizeStarCode(input.starCode);
  const name = input.authorName.trim();
  const uid = input.authorUid.trim();
  if ((input.requireStarCode ?? true) && !isValidStarCode(code)) {
    return { field: 'starCode', code: 'invalid_star_code' };
  }
  if (!input.requireStarCode && input.starCode.trim() !== '' && !isValidStarCode(code)) {
    return { field: 'starCode', code: 'invalid_star_code' };
  }
  if (Array.from(name).length > 15) {
    return { field: 'authorName', code: 'name_too_long' };
  }
  if (!isValidGameUid(uid)) {
    return { field: 'authorUid', code: 'invalid_uid' };
  }
  return null;
}

export function validateShopPublishInput(input: {
  starCode: string;
  authorName: string;
  authorUid: string;
  rawItemNames: string;
}): { error: ValidationIssue | null; itemNames: string[] } {
  const idError = validateIdentityInput({ ...input, requireStarCode: true });
  if (idError) return { error: idError, itemNames: [] };
  const itemNames = splitShopItemNames(input.rawItemNames);
  if (itemNames.length === 0) return { error: { field: 'itemNames', code: 'items_empty' }, itemNames: [] };
  if (itemNames.length > 50) return { error: { field: 'itemNames', code: 'items_too_many' }, itemNames };
  const invalid = itemNames.find((n) => Array.from(n).length === 0 || Array.from(n).length > 15);
  if (invalid) {
    return { error: { field: 'itemNames', code: 'item_name_invalid', detail: invalid }, itemNames };
  }
  return { error: null, itemNames };
}

export function validateVegetableRows(rows: VegetableRowInput[]): ValidationIssue | null {
  if (rows.length === 0) return { field: 'rows', code: 'items_empty' };
  if (rows.length > 50) return { field: 'rows', code: 'items_too_many' };
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const idError = validateIdentityInput({
      starCode: row.starCode,
      authorName: row.authorName,
      authorUid: row.gameUid,
      requireStarCode: true,
    });
    if (idError) return { ...idError, detail: String(i + 1) };
    const crop = row.cropName.trim();
    if (!crop) return { field: 'cropName', code: 'crop_required', detail: String(i + 1) };
    const priceNum = Number(row.price);
    if (!row.price.trim() || !Number.isFinite(priceNum) || !isValidCropPrice(crop, priceNum)) {
      const [min, max] = getCropPriceRange(crop);
      return { field: 'price', code: 'price_out_of_range', detail: `${crop} (${min}-${max})` };
    }
  }
  return null;
}

export function validateFlowerRows(rows: { flower: string; starCode: string }[]): ValidationIssue | null {
  if (rows.length === 0) return { field: 'rows', code: 'items_empty' };
  if (rows.length > 50) return { field: 'rows', code: 'items_too_many' };
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].flower.trim()) return { field: 'flower', code: 'flower_required', detail: String(i + 1) };
    if (!isValidStarCode(normalizeStarCode(rows[i].starCode))) {
      return { field: 'starCode', code: 'invalid_star_code', detail: String(i + 1) };
    }
  }
  return null;
}

export function validateConsignmentInput(input: {
  starCode: string;
  authorName: string;
  authorUid: string;
  items: { itemName: string; itemCount: string }[];
}): ValidationIssue | null {
  const idError = validateIdentityInput({ ...input, requireStarCode: true });
  if (idError) return idError;
  if (input.items.length === 0) return { field: 'items', code: 'items_empty' };
  if (input.items.length > 50) return { field: 'items', code: 'items_too_many' };
  for (const row of input.items) {
    const name = row.itemName.trim();
    if (!name || Array.from(name).length > 15) {
      return { field: 'itemName', code: 'item_name_invalid', detail: name };
    }
    const n = Number(row.itemCount);
    if (!Number.isSafeInteger(n) || n <= 0) {
      return { field: 'itemCount', code: 'item_count_invalid' };
    }
  }
  return null;
}

export function validateWantedInput(input: {
  starCode: string;
  authorName: string;
  authorUid: string;
  itemName: string;
  itemCount: string;
}): ValidationIssue | null {
  const idError = validateIdentityInput({ ...input, requireStarCode: true });
  if (idError) return idError;
  const name = input.itemName.trim();
  if (!name || Array.from(name).length > 15) {
    return { field: 'itemName', code: 'item_name_invalid', detail: name };
  }
  const n = Number(input.itemCount);
  if (!Number.isSafeInteger(n) || n <= 0) {
    return { field: 'itemCount', code: 'item_count_invalid' };
  }
  return null;
}
