/**
 * 友邻详情里的「送礼偏好」：最喜爱、喜欢、不喜欢三栏。每条右边的小按钮写着解锁了没有，点一下切换；
 * 确定没解锁的图标变灰。
 */
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import type { FoundGifts } from '@/services/neighborRecordService';
import { giftTagCount, giftTagItems, giftTagSamples } from '@/utils/handbookGiftTags';
import type { neighbors } from '@/utils/handbookNeighbors';
import type { LivingEntries } from '@/utils/livingLookup';
import { GIFT_REACTIONS, type GiftReaction } from '@/utils/neighborGifts';
import { giftKey } from '@/utils/neighborRecord';
import { HandbookItemIcon } from './HandbookItemIcon';

type Neighbor = (typeof neighbors)[number];
type Gift = Neighbor['gifts']['love'][number];

interface Props {
  neighbor: Neighbor;
  /** 家具和服饰的资料，按中文名 */
  living: LivingEntries;
  /** 这位友邻的记录；记录里没有的那条写「未记录」 */
  found: FoundGifts | undefined;
  /** 标签的名字和物品的名字，用界面语言 */
  tagLabel: (name: string) => string;
  itemLabel: (name: string) => string;
  onOpenTag: (reaction: GiftReaction, tag: Gift) => void;
  /** 点开一样礼物；没有资料可看的返回 undefined */
  opener: (name: string) => (() => void) | undefined;
  onToggle: (reaction: GiftReaction, name: string) => void;
}

/** 没解锁的图标，和图鉴里没收集的一样是灰的 */
const LOCKED = 'grayscale opacity-40';

export function NeighborGifts({ neighbor, living, found, tagLabel, itemLabel, onOpenTag, opener, onToggle }: Props) {
  const { t } = useTranslation();
  const stateOf = (reaction: GiftReaction, name: string): FoundState => {
    const known = found?.[reaction]?.[giftKey(name)];
    return known === undefined ? 'unknown' : known ? 'found' : 'locked';
  };
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {GIFT_REACTIONS.map((reaction) => (
        <div
          key={reaction}
          className="grid min-w-0 grid-cols-1 content-start gap-2 rounded-md border border-border bg-bg-canvas p-3"
        >
          <h4 className="text-sm font-semibold">{t(`handbook.${reaction}`)}</h4>
          {neighbor.gifts[reaction].map((gift) => gift.kind === 'tag' ? (
            <TagGift
              key={gift.name}
              tag={gift}
              list={giftTagItems(gift.name, living, neighbor.id)}
              state={stateOf(reaction, gift.name)}
              label={tagLabel(giftKey(gift.name))}
              itemLabel={itemLabel}
              onOpen={() => onOpenTag(reaction, gift)}
              onToggle={() => onToggle(reaction, gift.name)}
            />
          ) : (
            <ItemGift
              key={gift.name}
              name={gift.name}
              label={itemLabel(gift.name)}
              state={stateOf(reaction, gift.name)}
              onOpen={opener(gift.name)}
              onToggle={() => onToggle(reaction, gift.name)}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

type FoundState = 'found' | 'locked' | 'unknown';
const STATE_LABELS = { found: 'handbook.giftFound', locked: 'handbook.giftLocked', unknown: 'handbook.giftUnknown' } as const;

/** 解锁了没有，点一下切换。压在整张卡的点开区域上面 */
function FoundToggle({ state, label, onToggle }: { state: FoundState; label: string; onToggle: () => void }) {
  const { t } = useTranslation();
  const text = t(STATE_LABELS[state]);
  return (
    <button
      type="button"
      aria-pressed={state === 'found'}
      aria-label={`${text} · ${label}`}
      data-mp-tooltip={t(state === 'found' ? 'handbook.markGiftLocked' : 'handbook.markGiftFound')}
      data-gift-state={state}
      onClick={onToggle}
      className={clsx(
        'relative z-10 ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-xs border px-1.5 py-0.5 text-caption transition-colors hover:border-accent/60',
        state === 'found' ? 'border-transparent bg-[var(--mp-accent-soft)] font-medium text-accent' : 'border-border bg-bg-elevated text-text-secondary',
      )}
    >
      {state === 'found' && <Check className="h-3 w-3" />}
      {text}
    </button>
  );
}

const CARD = 'relative w-full rounded-sm border border-border bg-bg-elevated p-2 text-left text-xs';
const OPEN = 'min-w-0 text-left [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-sm';

function ItemGift({ name, label, state, onOpen, onToggle }: {
  name: string;
  label: string;
  state: FoundState;
  onOpen: (() => void) | undefined;
  onToggle: () => void;
}) {
  return (
    <div className={clsx(CARD, 'flex items-center gap-2', onOpen && 'transition-colors hover:border-accent/60')} data-named-gift={name}>
      <span className={clsx('shrink-0', state === 'locked' && LOCKED)}><HandbookItemIcon name={name} size={28} /></span>
      {onOpen ? <button type="button" onClick={onOpen} className={OPEN}><strong>{label}</strong> ›</button> : <strong className="min-w-0">{label}</strong>}
      <FoundToggle state={state} label={label} onToggle={onToggle} />
    </div>
  );
}

function TagGift({ tag, list, state, label, itemLabel, onOpen, onToggle }: {
  tag: Gift;
  /** 没有清单的（家具和服饰的资料还没加载完）只写名字，不能点 */
  list: ReturnType<typeof giftTagItems>;
  state: FoundState;
  label: string;
  itemLabel: (name: string) => string;
  onOpen: () => void;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const count = list && giftTagCount(list);
  const title = (
    <>
      <strong>{label}</strong>
      {count ? ` · ${t(list.source === 'recipe' ? 'handbook.giftTagRecipe' : 'handbook.itemCount', { count })}` : ''}
    </>
  );
  return (
    <div className={clsx(CARD, list && 'transition-colors hover:border-accent/60')} data-gift-tag-card={tag.name}>
      <div className="flex items-start gap-2">
        {list ? (
          <button type="button" data-gift-tag={tag.name} data-mp-tooltip={t('handbook.giftTagShowAll')} onClick={onOpen} className={OPEN}>
            {title}<span className="text-text-secondary"> ›</span>
          </button>
        ) : <span className="min-w-0">{title}</span>}
        <FoundToggle state={state} label={label} onToggle={onToggle} />
      </div>
      {/*
        只露出一行：这一栏放得下几个就显示几个，放不下的换到下一行，被裁掉。
        压在点开的区域上面，鼠标放上去才有名字；点它也一样打开清单
      */}
      <span
        className={clsx('relative z-10 mt-1 flex h-6 flex-wrap gap-1 overflow-hidden', list && 'cursor-pointer', state === 'locked' && LOCKED)}
        onClick={list ? onOpen : undefined}
        data-gift-tag-samples
      >
        {giftTagSamples(tag.preview, list).map((itemName) => (
          <span key={itemName} data-mp-tooltip={itemLabel(itemName)}>
            <HandbookItemIcon name={itemName} size={24} />
          </span>
        ))}
      </span>
    </div>
  );
}
