/**
 * The player's own posts on 聚合站: what is sent for a new one, what the site answers to it, which of them there still are, and how one is taken
 * down. That a post is his the site knows by a token, which it gives for each of them and `publicationStore` keeps.
 */
import { aggregatorFetch, getAggregatorOwnerTokens, MY_POSTS_TOKENS_PER_GROUP, setAggregatorOwnerToken } from '@/services/aggregatorService';
import { AGGREGATOR_CHANNELS, CHANNEL_ENDPOINT_MAP, isStillOpen, parseCropsData, siteTime, type AggregatorChannel, type AggregatorItem } from '@/catalog/listing';
import type { AggregatorAction, AggregatorMutateRequest, AggregatorMutateResponse, AggregatorOwnerTokens, MyPostsData } from './aggregatorContract';

/** Owner tokens this device holds, per channel: post id → token. */
export type OwnedTokens = Record<AggregatorChannel, Record<string, string>>;

export interface MyPost {
  key: string;
  channel: AggregatorChannel;
  id: string;
  name: string;
  crops?: string[];
  count: number | null;
  status: string;
  ended: boolean;
  pending: boolean;
  createdAt: string;
  starCode: string;
  ownerToken: string | null;
}

/** Token groups of the site's /api/my-posts request. */
export const CHANNEL_TOKEN_GROUP: Readonly<Record<AggregatorChannel, keyof AggregatorOwnerTokens>> = {
  shop: 'shop',
  vegetable_price: 'tickets',
  featured_flower: 'featuredFlowers',
  consignment: 'consignment',
  wanted: 'wanted',
};

/** How a post is taken down. The site has no way to take a featured flower down, so it has no action here. */
export const MY_POST_DELIST_ACTIONS: Readonly<Record<AggregatorChannel, AggregatorAction | null>> = {
  shop: 'close_shop_item',
  vegetable_price: 'delete_vegetable_price',
  featured_flower: null,
  consignment: 'delete_consignment_item',
  wanted: 'close_wanted_item',
};

// The site names post types its own way; both spellings are accepted.
const TYPE_CHANNELS: Readonly<Record<string, AggregatorChannel>> = {
  gelian_shop: 'shop',
  shop: 'shop',
  vegetable_price: 'vegetable_price',
  featured_flower: 'featured_flower',
  featured_flowers: 'featured_flower',
  flower: 'featured_flower',
  consignment: 'consignment',
  wanted: 'wanted',
};
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const has = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);
const text = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';

export function collectOwnedTokens(now = Date.now()): OwnedTokens {
  return Object.fromEntries(
    AGGREGATOR_CHANNELS.map(channel => [channel, getAggregatorOwnerTokens(CHANNEL_ENDPOINT_MAP[channel], now)]),
  ) as OwnedTokens;
}

/** Batch publishes share one token, so groups are de-duplicated; the newest tokens win past the bound. */
export function buildMyPostsTokenGroups(owned: OwnedTokens): Required<AggregatorOwnerTokens> {
  const groups: Required<AggregatorOwnerTokens> = { tickets: [], shop: [], wanted: [], consignment: [], featuredFlowers: [] };
  for (const channel of AGGREGATOR_CHANNELS) {
    const group = groups[CHANNEL_TOKEN_GROUP[channel]];
    for (const token of Object.values(owned[channel] ?? {})) if (!group.includes(token)) group.push(token);
  }
  for (const key of Object.keys(groups) as (keyof AggregatorOwnerTokens)[]) groups[key] = groups[key].slice(-MY_POSTS_TOKENS_PER_GROUP);
  return groups;
}

function resolveChannel(type: string, id: string, owned: OwnedTokens): AggregatorChannel | null {
  if (has(TYPE_CHANNELS, type)) return TYPE_CHANNELS[type];
  const matches = AGGREGATOR_CHANNELS.filter(channel => has(owned[channel] ?? {}, id));
  return matches.length === 1 ? matches[0] : null;
}

function extractVegetableCrops(item: Record<string, unknown>, name: string): string[] {
  const fromData = parseCropsData(item.crops_data ?? item.cropsData).map(entry => entry.crop.trim()).filter(Boolean);
  if (fromData.length) return [...new Set(fromData)];
  const additional = item.additional_data ?? item.additionalData;
  const additionalCrop = additional && typeof additional === 'object' && !Array.isArray(additional)
    ? text((additional as Record<string, unknown>).cropName) || text((additional as Record<string, unknown>).crop_name)
    : '';
  const direct = text(item.related_name) || text(item.relatedName) || text(item.crop_name) || text(item.cropName) || additionalCrop;
  if (direct) return [direct];
  const fromName = parseCropsData(name).map(entry => entry.crop.trim()).filter(Boolean);
  if (fromName.length) return [...new Set(fromName)];
  const stripped = name.replace(/\s+\d+(?:\.\d+)?\s*(?:碎钱|元|币)?$/, '').trim();
  return stripped ? [...new Set(stripped.split(/[/,，、]+/).map(part => part.trim()).filter(Boolean))] : [];
}

/** Keep only posts of the five channels; ongoing posts first, newest first. */
export function parseMyPosts(data: unknown, owned: OwnedTokens): MyPost[] {
  const items = data && typeof data === 'object' && Array.isArray((data as MyPostsData).items) ? (data as MyPostsData).items : [];
  const seen = new Set<string>();
  const posts: MyPost[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const id = text(item.id);
    if (!SAFE_ID_RE.test(id)) continue;
    const channel = resolveChannel(text(item.type).toLowerCase(), id, owned);
    if (!channel) continue;
    const key = `${channel}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = text(item.item_name) || text(item.itemName) || text(item.title) || text(item.flower);
    const status = text(item.status).toLowerCase() || 'active';
    const count = Number(item.item_count ?? item.itemCount);
    const tokens = owned[channel] ?? {};
    posts.push({
      key,
      channel,
      id,
      name,
      ...(channel === 'vegetable_price' ? { crops: extractVegetableCrops(item, name) } : {}),
      count: Number.isSafeInteger(count) && count > 0 ? count : null,
      status,
      ended: !isStillOpen({ status }),
      pending: status === 'pending',
      createdAt: text(item.published_at) || text(item.publishedAt) || text(item.created_at) || text(item.createdAt),
      starCode: text(item.star_code) || text(item.starCode),
      ownerToken: has(tokens, id) ? tokens[id] : null,
    });
  }
  const order = (channel: AggregatorChannel) => AGGREGATOR_CHANNELS.indexOf(channel);
  return posts.sort((a, b) => order(a.channel) - order(b.channel) || Number(a.ended) - Number(b.ended) || (siteTime(b.createdAt) ?? 0) - (siteTime(a.createdAt) ?? 0));
}

/** Asks the site which of this device's posts still exist. No request is sent without tokens. */
export async function loadMyPosts(now = Date.now()): Promise<MyPost[]> {
  const owned = collectOwnedTokens(now);
  const response = await aggregatorFetch<MyPostsData>({ endpoint: 'my_posts', ownerTokens: buildMyPostsTokenGroups(owned) });
  return parseMyPosts(response.data, owned);
}

export function buildDelistRequest(post: MyPost): AggregatorMutateRequest | null {
  const action = MY_POST_DELIST_ACTIONS[post.channel];
  if (!action || !post.ownerToken || post.ended) return null;
  return { action, id: post.id, data: { ownerToken: post.ownerToken } };
}

/** After a successful take-down the token has no further use on this device. */
export function forgetMyPost(post: MyPost, now = Date.now()): void {
  setAggregatorOwnerToken(CHANNEL_ENDPOINT_MAP[post.channel], post.id, null, now);
}

/** The text that goes with a price. Where the site gives nothing else, `vegetablePrices` reads the crop and the price back from the title */
export function buildVegetableTitle(cropName: string, price: number): string {
  return `${cropName} ${price}碎钱`;
}

export function buildVegetableContent(starCode: string, gameUid: string, note: string): string {
  const parts: string[] = [`星空码: ${starCode}`];
  if (gameUid) parts.push(`UID: ${gameUid}`);
  if (note.trim()) parts.push(note.trim());
  return parts.join(' | ');
}

/** Extract safe (id, ownerToken) pairs from any creation mutation response shape. */
export function extractOwnerEntriesFromMutationResponse(
  response: AggregatorMutateResponse<unknown>,
): { id: string; ownerToken: string }[] {
  const out: { id: string; ownerToken: string }[] = [];
  const seen = new Set<string>();
  const topToken = typeof response.ownerToken === 'string' && response.ownerToken ? response.ownerToken : null;

  const pushEntry = (rawId: unknown, rawToken: unknown) => {
    const id = rawId == null ? '' : String(rawId).trim();
    const token = typeof rawToken === 'string' && rawToken.length > 0 && rawToken.length <= 512
      ? rawToken
      : topToken;
    if (!id || !token || !SAFE_ID_RE.test(id) || seen.has(id)) return;
    seen.add(id);
    out.push({ id, ownerToken: token });
  };

  const visit = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      if (rec.id !== undefined) {
        pushEntry(rec.id, rec.ownerToken);
      }
      if (rec.item && typeof rec.item === 'object') visit(rec.item);
      if (Array.isArray(rec.items)) visit(rec.items);
      if (Array.isArray(rec.created)) visit(rec.created);
      if (rec.ticket && typeof rec.ticket === 'object') visit(rec.ticket);
    }
  };

  visit(response.data);
  return out;
}

/** Extract on-sale matching items returned when creating a wanted request. */
export function extractWantedMatches(data: unknown): AggregatorItem[] {
  if (!data || typeof data !== 'object') return [];
  const rec = data as Record<string, unknown>;
  const raw = Array.isArray(rec.matches)
    ? rec.matches
    : rec.data && typeof rec.data === 'object' && Array.isArray((rec.data as Record<string, unknown>).matches)
      ? ((rec.data as Record<string, unknown>).matches as unknown[])
      : [];
  return raw.filter((entry): entry is AggregatorItem => Boolean(entry && typeof entry === 'object'));
}
