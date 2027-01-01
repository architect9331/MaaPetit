/** Which posts on 聚合站 the player has given a heart. The site keeps the numbers, but does not say which were his */

/** So many are remembered, the newest */
export const MAX_LIKES = 2_000;

export const aggregatorLikeKey = (channel: string, id: string | number) => `${channel}:${String(id).slice(0, 128)}`;

export const readLikes = (stored: unknown): ReadonlySet<string> =>
  new Set((Array.isArray(stored) ? stored : []).filter((value): value is string => typeof value === 'string').slice(-MAX_LIKES));

export function withLike(likes: ReadonlySet<string>, key: string, liked: boolean): ReadonlySet<string> {
  const next = new Set(likes);
  if (liked) next.add(key);
  else next.delete(key);
  return next;
}

/** What the number becomes before the site has answered, and by how much, which is none when there was none to take away */
export function optimisticAggregatorLikeCount(current: number, wasLiked: boolean): { next: number; appliedDelta: number } {
  const next = Math.max(0, current + (wasLiked ? -1 : 1));
  return { next, appliedDelta: next - current };
}

export function rollbackAggregatorLikeCount(current: number, appliedDelta: number): number {
  return Math.max(0, current - appliedDelta);
}
