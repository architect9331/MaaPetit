/**
 * 本机常用身份: who the player is on 聚合站, for the forms to be filled in with. Several for somebody with more than one account; the forms begin
 * with the default one. Whether a post is his own the site knows by other means (`services/publicationStore.ts`).
 */
import { isValidStarCode, normalizeStarCode } from '@/catalog/starCode';
import { randomUUID } from '@/utils/randomUUID';
import { isValidGameUid, maskUid } from '@/utils/uid';

export interface AggregatorIdentity { starCode: string; authorName: string; authorUid: string }
export interface AggregatorIdentityProfile extends AggregatorIdentity { id: string; label: string }
export interface Identities { profiles: readonly AggregatorIdentityProfile[]; defaultId: string | null }

export const MAX_IDENTITIES = 20;
const MAX_LABEL = 20;
const MAX_NAME = 15;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const lengthOf = (text: string) => Array.from(text).length;
const clipped = (value: unknown, max: number) => (typeof value === 'string' ? Array.from(value.trim()).slice(0, max).join('') : '');
const objectOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null);

/** What of an identity can still be used; the rest is empty */
function readIdentity(raw: Record<string, unknown>): AggregatorIdentity {
  const starCode = typeof raw.starCode === 'string' ? normalizeStarCode(raw.starCode) : '';
  const authorUid = typeof raw.authorUid === 'string' ? raw.authorUid.trim() : '';
  return { starCode: isValidStarCode(starCode) ? starCode : '', authorName: clipped(raw.authorName, MAX_NAME), authorUid: isValidGameUid(authorUid) ? authorUid : '' };
}

const saysNothing = ({ starCode, authorName, authorUid }: AggregatorIdentity) => !starCode && !authorName && !authorUid;

/** The default one is among them, or the first is */
const withDefault = (profiles: AggregatorIdentityProfile[], defaultId: unknown): Identities =>
  ({ profiles, defaultId: profiles.some(({ id }) => id === defaultId) ? defaultId as string : profiles[0]?.id ?? null });

/** What was saved. `before` is the single one from before there could be several */
export function readIdentities(stored: unknown, before: unknown): Identities {
  const raw = objectOf(stored);
  if (!raw) {
    const identity = readIdentity(objectOf(before) ?? {});
    return withDefault(saysNothing(identity) ? [] : [{ id: 'default', label: '', ...identity }], 'default');
  }
  const profiles: AggregatorIdentityProfile[] = [];
  for (const [i, entry] of (Array.isArray(raw.profiles) ? raw.profiles.slice(0, MAX_IDENTITIES) : []).entries()) {
    const profile = objectOf(entry);
    if (!profile) continue;
    const id = typeof profile.id === 'string' && SAFE_ID.test(profile.id) ? profile.id : `id-${i + 1}`;
    const label = clipped(profile.label, MAX_LABEL);
    const identity = readIdentity(profile);
    if ((!label && saysNothing(identity)) || profiles.some((other) => other.id === id)) continue;
    profiles.push({ id, label, ...identity });
  }
  return withDefault(profiles, raw.defaultId);
}

/** What the player filled in, as it is kept: empty ones are left out. Throws when one of them cannot be right */
export function tidyIdentities({ profiles, defaultId }: Identities): Identities {
  if (!Array.isArray(profiles) || profiles.length > MAX_IDENTITIES) throw new Error('Invalid identity');
  const tidy: AggregatorIdentityProfile[] = [];
  for (const [i, item] of profiles.entries()) {
    const starCode = normalizeStarCode(item.starCode ?? '');
    const [authorName, authorUid, label] = [item.authorName, item.authorUid, item.label].map((text) => (text ?? '').trim());
    if (!label && saysNothing({ starCode, authorName, authorUid })) continue;
    if ((starCode && !isValidStarCode(starCode)) || !isValidGameUid(authorUid) || lengthOf(authorName) > MAX_NAME || lengthOf(label) > MAX_LABEL) throw new Error('Invalid identity');
    const given = typeof item.id === 'string' && SAFE_ID.test(item.id) ? item.id : `id-${i + 1}`;
    tidy.push({ id: tidy.some(({ id }) => id === given) ? `${given}-${i + 1}` : given, label, starCode, authorName, authorUid });
  }
  return withDefault(tidy, defaultId);
}

/**
 * What the player made of the ones that he had `opened`, put into those that are there `now`. Another window may have added some meanwhile:
 * those he has not seen, so they stay.
 */
export function editedIdentities(now: Identities, opened: Identities, edited: Identities): Identities {
  const known = new Set([...opened.profiles, ...edited.profiles].map(({ id }) => id));
  return withDefault([...edited.profiles, ...now.profiles.filter(({ id }) => !known.has(id))].slice(0, MAX_IDENTITIES), edited.defaultId);
}

/** Whom the forms begin with; all empty when there is none */
export function defaultIdentity({ profiles, defaultId }: Identities): AggregatorIdentity {
  const { starCode = '', authorName = '', authorUid = '' } = profiles.find(({ id }) => id === defaultId) ?? profiles[0] ?? {};
  return { starCode, authorName, authorUid };
}

export const newIdentity = (): AggregatorIdentityProfile => ({ id: `id-${randomUUID().slice(0, 8)}`, label: '', starCode: '', authorName: '', authorUid: '' });

/** How one is called where the player picks it: by what he named it, with what else tells it apart */
export function identityLabel({ label, starCode, authorName, authorUid }: Omit<AggregatorIdentityProfile, 'id'>, fallback: string): string {
  const [named, name, uid] = [label, authorName, authorUid].map((text) => text.trim());
  const code = normalizeStarCode(starCode);
  const masked = uid ? `UID ${maskUid(uid)}` : '';
  const main = named || name || code || masked || fallback;
  const details = [name, code || masked].filter((text) => text && text !== main);
  return details.length ? `${main} (${details.join(' · ')})` : main;
}
