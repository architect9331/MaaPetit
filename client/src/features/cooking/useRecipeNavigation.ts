import { useEffect, useRef, useState } from 'react';
import { cuisineById } from '@/utils/handbookCooking';

export function useRecipeNavigation(open: boolean, isPage: boolean, initialRecipeId?: string | null, jumpSeq?: number) {
  const [tab, setTab] = useState<'recipes' | 'inventory' | 'autoCook' | 'explore'>('recipes');
  const [detailStack, setDetailStack] = useState<string[]>(() => (initialRecipeId ? [initialRecipeId] : []));
  const detailId = detailStack[detailStack.length - 1] ?? null;
  const previousDetailId = detailStack.length > 1 ? detailStack[detailStack.length - 2] : null;
  const detailRecipe = detailId ? cuisineById.get(detailId) : undefined;
  const previousDetailRecipe = previousDetailId ? cuisineById.get(previousDetailId) : undefined;

  const openDetail = (id: string) => setDetailStack([id]);
  const pushDetail = (id: string) =>
    setDetailStack((prev) => {
      if (prev[prev.length - 1] === id) return prev;
      if (prev.length >= 2 && prev[prev.length - 2] === id) return prev.slice(0, -1);
      return [...prev, id];
    });
  const popDetail = () => setDetailStack((prev) => prev.slice(0, -1));
  const closeDetail = () => setDetailStack([]);

  const lastAppliedJumpSeqRef = useRef<number>(0);
  const initializedModalRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (isPage && jumpSeq !== undefined) {
      if (jumpSeq === 0 || jumpSeq === lastAppliedJumpSeqRef.current) return;
      lastAppliedJumpSeqRef.current = jumpSeq;
    } else if (!isPage) {
      if (initializedModalRef.current) return;
      initializedModalRef.current = true;
    }
    setDetailStack(initialRecipeId ? [initialRecipeId] : []);
    if (initialRecipeId) setTab('recipes');
  }, [open, isPage, jumpSeq, initialRecipeId]);

  return { tab, setTab, detailRecipe, previousDetailRecipe, openDetail, pushDetail, popDetail, closeDetail };
}
