import {
  Play,
  Gift,
  CalendarCheck,
  Compass,
  BookOpen,
  Store,
  Ticket,
  Sparkles,
  Power,
  Fish,
  ChefHat,
  Sprout,
  Wrench,
  Timer,
  Clock,
  MessageSquare,
  Bell,
  XCircle,
} from 'lucide-react';
import { ItemIcon } from '@/components/items/ItemIcon';
import { GAME_ICONS } from '@/assets/gameIcons';
import clsx from 'clsx';

/** Artideck circular medallion / system icon badge for desktop queue rows, add-task catalog, and detail header */
export function TaskMedallion({
  taskName,
  size = 'sm',
  dimmed = false,
}: {
  taskName: string;
  size?: 'sm' | 'lg';
  dimmed?: boolean;
}) {
  const lower = taskName.toLowerCase();
  const iconPx = size === 'lg' ? 24 : 18;
  const lucideCls = size === 'lg' ? 'size-6' : 'size-[18px]';
  const isLg = size === 'lg';

  if (lower.includes('close_game') || lower.includes('shutdown') || lower.includes('__mxu_power__')) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <Power className={lucideCls} />
      </span>
    );
  }

  if (lower.includes('killproc')) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <XCircle className={lucideCls} />
      </span>
    );
  }

  if (lower.includes('__mxu_sleep__')) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <Timer className={lucideCls} />
      </span>
    );
  }

  if (lower.includes('__mxu_waituntil__')) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <Clock className={lucideCls} />
      </span>
    );
  }

  if (lower.includes('__mxu_notify__')) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <MessageSquare className={lucideCls} />
      </span>
    );
  }

  if (lower.includes('__mxu_webhook__')) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <Bell className={lucideCls} />
      </span>
    );
  }

  if (
    lower.includes('__pre_action__') ||
    lower.includes('launch') ||
    lower.includes('start_game') ||
    lower.includes('__mxu_')
  ) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <Play className={lucideCls} />
      </span>
    );
  }

  if (lower.includes('inspect') || lower.includes('test') || lower.includes('dev')) {
    return (
      <span className={clsx('mp-medallion text-text-secondary', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
        <Wrench className={lucideCls} />
      </span>
    );
  }

  let bundledIconSrc: string | null = null;
  let itemIconName: string | null = null;
  let fallback = <Sparkles className={clsx(lucideCls, 'text-accent')} />;

  if (lower.includes('fish')) {
    bundledIconSrc = GAME_ICONS.fish;
    fallback = <Fish className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('cook')) {
    bundledIconSrc = GAME_ICONS.dish;
    fallback = <ChefHat className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('market')) {
    itemIconName = '番茄';
    bundledIconSrc = GAME_ICONS.wheat;
    fallback = <Sprout className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('crop') || lower.includes('plant')) {
    bundledIconSrc = GAME_ICONS.wheat;
    fallback = <Sprout className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('flower')) {
    bundledIconSrc = GAME_ICONS.flower;
    fallback = <Sparkles className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('mail')) {
    bundledIconSrc = GAME_ICONS.gift;
    fallback = <Gift className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('event') || lower.includes('daily') || lower.includes('sign')) {
    bundledIconSrc = GAME_ICONS.trophy;
    fallback = <CalendarCheck className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('bazaar') || lower.includes('shop')) {
    bundledIconSrc = GAME_ICONS.starsea;
    fallback = <Store className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('encyclopedia')) {
    bundledIconSrc = GAME_ICONS.cards;
    fallback = <BookOpen className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('footprint')) {
    bundledIconSrc = GAME_ICONS.ticket;
    fallback = <BookOpen className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('navigate')) {
    fallback = <Compass className={clsx(lucideCls, 'text-accent')} />;
  } else if (lower.includes('redeem')) {
    bundledIconSrc = GAME_ICONS.ticket;
    fallback = <Ticket className={clsx(lucideCls, 'text-accent')} />;
  }

  return (
    <span className={clsx('mp-medallion', isLg && 'mp-medallion-lg', dimmed && 'opacity-55')}>
      {itemIconName ? (
        <ItemIcon
          name={itemIconName}
          size={iconPx}
          fallback={
            bundledIconSrc ? (
              <img
                src={bundledIconSrc}
                alt=""
                aria-hidden="true"
                width={iconPx}
                height={iconPx}
                style={{ width: iconPx, height: iconPx }}
                className="inline-block shrink-0 object-contain select-none mp-sprite-shadow"
              />
            ) : (
              fallback
            )
          }
        />
      ) : bundledIconSrc ? (
        <img
          src={bundledIconSrc}
          alt=""
          aria-hidden="true"
          width={iconPx}
          height={iconPx}
          style={{ width: iconPx, height: iconPx }}
          className="inline-block shrink-0 object-contain select-none mp-sprite-shadow"
        />
      ) : (
        fallback
      )}
    </span>
  );
}
