/**
 * 友邻礼物 #标签的物品清单浮层。
 *
 * 和 RecipePeekCard 一样原地弹出，不销毁友邻手册上下文。清单来自 giftTagItems：
 * 本地图鉴能归类的直接列出；用到 BWIKI 玩家整理的，浮层里写明出处和「可能不全」。
 * 颜色标签按花色推测的花单独成组，标注「推测」。扫描过背包时，标出每样有几件，有的排在前面；服饰数的是友邻版。
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

import { loadBagShelves, useBag } from '@/services/bagService';
import { loadBagItemIds, type BagItemIds } from '@/utils/bagItemIds';
import { findInBag, type BagEntry } from '@/utils/bagLiving';
import { giftTagCount, giftTagItems } from '@/utils/handbookGiftTags';
import type { LivingEntries } from '@/utils/livingLookup';
import { neighborVersionId } from '@/utils/neighborVersion';
import { loggers } from '@/utils/logger';
import { BagCount } from '../living/BagControls';
import { ModalPortal, useModalFocusTrap } from '../ui/Modal';
import { HandbookItemIcon } from './HandbookItemIcon';

const SOURCE_NOTES = {
  local: 'handbook.itemCount',
  wiki: 'handbook.giftTagWiki',
  recipe: 'handbook.giftTagRecipe',
} as const;

interface Props {
  /** 要展开的标签；传 null 表示不显示 */
  tag: { name: string } | null;
  /** 是哪位友邻的标签 */
  neighborId: string;
  /** 把中文名转成当前界面语言 */
  label: (zhText: string) => string;
  onClose: () => void;
  /** 家具和服饰的资料，按中文名 */
  living: LivingEntries;
  /** 点开一样东西；没有资料可看的返回 undefined */
  opener: (name: string) => (() => void) | undefined;
  /** 能跳转聚合站 */
  market?: boolean;
  /** 这个标签解锁了没有，和点按钮切换 */
  found: boolean;
  onToggleFound: () => void;
}

export function GiftTagPeek({ tag, neighborId, label, onClose, living, opener, market = false, found, onToggleFound }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  // 没有清单的标签不弹浮层，焦点也不该被困住
  const list = tag ? giftTagItems(tag.name, living, neighborId) : null;
  const open = Boolean(list);
  useModalFocusTrap({ active: open, containerRef: dialog, onEscape: onClose });
  const shelves = useBag((state) => state.shelves);
  const [ids, setIds] = useState<BagItemIds | null>(null);
  useEffect(() => {
    if (!open) return;
    void loadBagShelves();
    loadBagItemIds().then(setIds, (error: unknown) => loggers.app.warn('读取背包物品名单失败:', error));
  }, [open]);
  if (!tag || !list) return null;
  const inBag = new Map<string, BagEntry>();
  for (const name of [...list.items, ...list.inferred]) {
    const id = ids?.get(name);
    if (id === undefined) continue;
    // 服饰能送的是友邻版，和背包里自己穿的分开数
    const entry = findInBag(shelves, living.get(name)?.catalog.id === 'clothing' ? neighborVersionId(id) : id);
    if (entry) inBag.set(name, entry);
  }
  // 格连商店有售的家具和服饰，点开后能去聚合站搜；服饰买到的是普通款，不能直接送，小卡里写明
  const sold = list.items.some((name) => living.get(name)?.item.glenn !== undefined);
  const title = `#${label(tag.name.replace(/^#/, ''))}`;

  return (
    <ModalPortal>
      {/* z-[160]：压在 HandbookModal(130) 与 DialogFrame(150) 之上。 */}
      <div
        className="fixed inset-0 z-[160] grid place-items-center bg-black/50 p-4"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialog}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          tabIndex={-1}
          data-gift-tag-peek={tag.name}
          className="flex max-h-[80vh] w-full max-w-xl flex-col gap-3 rounded-2xl border border-border bg-bg-secondary p-4 text-text-primary shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate font-bold">{title}</p>
              <p className="text-xs text-text-secondary" data-gift-tag-source={list.source}>
                {t(SOURCE_NOTES[list.source], { count: giftTagCount(list) })}
                {market && sold && <span data-gift-tag-market> · {t('handbook.giftTagMarket')}</span>}
              </p>
            </div>
            <button type="button" onClick={onToggleFound} aria-pressed={found} data-gift-tag-found className="mp-btn mp-btn-xs ml-auto shrink-0">
              {t(found ? 'handbook.giftFound' : 'handbook.markGiftFound')}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('handbook.close')}
              className="rounded-lg border border-border bg-bg-primary p-1.5 text-text-secondary hover:border-accent/60"
            >
              <X size={16} />
            </button>
          </div>
          <div className="min-h-0 space-y-2 overflow-y-auto pr-1">
            <ItemGrid items={list.items} label={label} opener={opener} inBag={inBag} />
            {list.inferred.length > 0 && (
              <>
                <p className="text-xs font-semibold text-text-secondary" data-gift-tag-inferred>
                  {t('handbook.giftTagInferred', { count: list.inferred.length })}
                </p>
                <ItemGrid items={list.inferred} label={label} opener={opener} inBag={inBag} />
              </>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

function ItemGrid({ items, label, opener, inBag }: Pick<Props, 'label' | 'opener'> & {
  items: readonly string[];
  inBag: ReadonlyMap<string, BagEntry>;
}) {
  const box = 'flex w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-bg-elevated px-2 py-1 text-left text-xs';
  const sorted = [...items.filter((item) => inBag.has(item)), ...items.filter((item) => !inBag.has(item))];
  return (
    <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
      {sorted.map((item) => {
        const content = (
          <>
            <HandbookItemIcon name={item} size={24} />
            <span className="min-w-0 flex-1 truncate" data-mp-tooltip={label(item)}>{label(item)}</span>
            <BagCount entry={inBag.get(item) ?? null} compact />
          </>
        );
        const open = opener(item);
        return (
          <li key={item} className="min-w-0">
            {open ? (
              <button type="button" onClick={open} className={`${box} transition-colors hover:border-accent/60`}>
                {content}
                <span aria-hidden="true" className="ml-auto shrink-0 text-text-secondary">›</span>
              </button>
            ) : (
              <span className={box}>{content}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
