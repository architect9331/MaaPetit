/** What the player does with a post of somebody: a heart, an offer to help, or anything else that is sent off for it. One at a time for each post */
import { useCallback, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { getItemLikes, type AggregatorChannel, type AggregatorItem } from '@/catalog/listing';
import { aggregatorLikeKey, optimisticAggregatorLikeCount, rollbackAggregatorLikeCount, withLike } from '@/records/aggregator';
import { keepLike, keepOffer, savedLikes, savedOffers } from '@/records/aggregator/store';
import type { AggregatorMutateRequest } from '@/services/aggregatorContract';
import { aggregatorMutate, getAggregatorClientToken } from '@/services/aggregatorService';
import { getAggregatorErrorKey } from './errorText';

export function useAggregatorActions({ channel, loadFeed, updateFeedItem, t }: {
  channel: AggregatorChannel;
  loadFeed: (forceRefresh?: boolean, append?: boolean) => Promise<void>;
  updateFeedItem: (id: string, update: (item: AggregatorItem) => AggregatorItem) => void;
  t: TFunction;
}) {
  const [offerIds, setOfferIds] = useState(savedOffers);
  const [busyKeys, setBusyKeys] = useState<string[]>([]);
  const pending = useRef(new Set<string>());
  const [clientToken] = useState(getAggregatorClientToken);
  const [liked, setLiked] = useState(() => savedLikes(clientToken));
  const likedItems = useRef(liked);

  /** Whether it was done; the player is told when it was not */
  const run = useCallback(async (key: string, request: AggregatorMutateRequest, refresh = true) => {
    if (pending.current.has(key)) return false;
    pending.current.add(key);
    setBusyKeys([...pending.current]);
    try {
      await aggregatorMutate(request);
      if (refresh) await loadFeed(true);
      return true;
    } catch (cause) {
      toast.error(t(getAggregatorErrorKey(cause)));
      return false;
    } finally {
      pending.current.delete(key);
      setBusyKeys([...pending.current]);
    }
  }, [loadFeed, t]);

  /** Shown at once, and taken back when the site does not take it. The posts under a product of the shop are not in the feed: `updateSeller` */
  const like = async (item: AggregatorItem, updateSeller?: (delta: number) => void) => {
    const id = String(item.id);
    const key = `like:${channel}:${id}`;
    if (pending.current.has(key)) return;
    const itemLikeKey = aggregatorLikeKey(channel, id);
    const wasLiked = likedItems.current.has(itemLikeKey);
    const show = (on: boolean) => {
      likedItems.current = withLike(likedItems.current, itemLikeKey, on);
      setLiked(likedItems.current);
    };
    show(!wasLiked);
    const countChange = optimisticAggregatorLikeCount(getItemLikes(item), wasLiked);
    if (updateSeller) updateSeller(countChange.appliedDelta);
    else updateFeedItem(id, (old) => ({ ...old, likes: countChange.next }));
    const data = { targetType: channel, likerToken: clientToken };
    if (await run(key, { action: 'like_item', id, data }, false)) {
      keepLike(clientToken, itemLikeKey, !wasLiked);
      return;
    }
    show(wasLiked);
    if (updateSeller) updateSeller(-countChange.appliedDelta);
    else updateFeedItem(id, (old) => ({ ...old, likes: rollbackAggregatorLikeCount(getItemLikes(old), countChange.appliedDelta) }));
  };

  const noteOffer = (id: string, offered: boolean) => setOfferIds(keepOffer(id, offered));

  return { offerIds, noteOffer, busyKeys, liked, run, like };
}
