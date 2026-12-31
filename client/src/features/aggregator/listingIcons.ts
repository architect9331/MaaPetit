/**
 * The pictures of what a listing offers. There it is no name but a text that somebody typed: several things in one line, with a price, a
 * number or a wish around them. Nothing is asked of the wiki for it, and a word for a whole kind gets no picture.
 */
import { pictureOf, PICTURED_NAMES, tidyName, type ItemPicture } from '@/components/items/itemIcons';
import type { AggregatorChannel } from '@/catalog/listing';
import type { MyPost } from '@/services/aggregatorPosts';

export type ListingIconInput = string | {
  item_name?: string;
  flower?: string;
  crops?: readonly { crop: string }[];
};

/** Who looks for friends offers nothing, whatever he names besides */
const socialOnly = (text: string) => /^(?:互刷|互赞|互访|交友|求好友|加好友|求赞|帮刷|求帮刷|蹲好友)/.test(text);

function clean(name: string): string {
  return name
    .replace(/\([^)]*\)|（[^）]*）|【[^】]*】|\[[^\]]*\]/g, '')
    .replace(/\s*(?:[¥￥]|售价[:：]?|价格[:：]?|单价[:：]?)\s*\d+(?:\.\d+)?\s*(?:元|碎钱|币)?\s*$/i, '')
    .replace(/\s*\d+(?:\.\d+)?\s*(?:r|元|碎钱|钱|币)(?:\s*\/\s*(?:个|件|份|组))?\s*$/i, '')
    .replace(/\s*[*×x]\s*\d+\s*(?:个|件|份|组)?\s*$/i, '')
    .replace(/\s+\d+(?:\.\d+)?\s*(?:个|件|份|组)?\s*$/, '')
    .replace(/^(?:求购|收购|出售|求|收|出|卖|换)\s*/, '').trim();
}

interface TrieNode { children: Map<string, TrieNode>; name?: string }
let trie: TrieNode | undefined;
/** The longest names in a text that do not overlap, in their order there */
function namesIn(text: string): string[] {
  if (socialOnly(text)) return [];
  if (!trie) {
    trie = { children: new Map() };
    for (const name of PICTURED_NAMES) {
      if (name.length < 2) continue;
      let node = trie;
      for (const character of name) {
        if (!node.children.has(character)) node.children.set(character, { children: new Map() });
        node = node.children.get(character)!;
      }
      node.name = name;
    }
  }
  const candidates: { start: number; end: number; name: string }[] = [];
  for (let start = 0; start < text.length; start++) {
    let node = trie;
    for (let end = start; end < text.length; end++) {
      const child = node.children.get(text[end]); if (!child) break; node = child;
      if (node.name) candidates.push({ start, end: end + 1, name: node.name });
    }
  }
  candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const chosen: typeof candidates = [];
  for (const candidate of candidates) if (!chosen.some(other => candidate.start < other.end && candidate.end > other.start)) chosen.push(candidate);
  return chosen.sort((a, b) => a.start - b.start).map(({ name }) => name);
}

/** What a text offers: itself when it is a name, else without what stands around it, else each of its parts, else the names in them */
function offered(text: string, chosen: boolean): string[] {
  const label = pictureOf(text)?.label;
  // Crops and flowers were chosen from a list, there is nothing else to look for in them
  if (label || chosen) return label ? [label] : [];
  const cleaned = clean(text), cleanedLabel = pictureOf(cleaned)?.label;
  if (cleanedLabel) return [cleanedLabel];
  return cleaned.split(/[,，、;；\n|/+]+/).map(value => clean(value.trim())).filter(Boolean).flatMap((part) => pictureOf(part)?.label ?? namesIn(part));
}

const cache = new Map<string, readonly string[]>();

export function listingIcons(channel: AggregatorChannel, input: ListingIconInput): ItemPicture[] {
  const names = channel === 'vegetable_price' && typeof input !== 'string'
    ? (input.crops ?? []).map(crop => tidyName(crop.crop)).filter(Boolean)
    : [tidyName(typeof input === 'string' ? input : channel === 'featured_flower' ? input.flower ?? '' : input.item_name ?? '')];
  const chosen = channel === 'vegetable_price' || channel === 'featured_flower';
  const key = JSON.stringify([chosen, names]);
  let labels = cache.get(key);
  if (!labels) {
    labels = [...new Set(names.flatMap((name) => offered(name.slice(0, 512), chosen)))];
    cache.set(key, labels);
    if (cache.size > 512) cache.delete(cache.keys().next().value!);
  }
  return labels.flatMap((label) => pictureOf(label) ?? []);
}

/** The pictures of one of the player's own posts */
export function getMyPostIconInput(post: MyPost): ListingIconInput {
  if (post.channel === 'featured_flower') return { flower: post.name };
  if (post.channel === 'vegetable_price') return { crops: (post.crops ?? []).map(crop => ({ crop })) };
  return { item_name: post.name };
}
