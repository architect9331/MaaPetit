import clsx from 'clsx';
import type { ReactNode } from 'react';

/**
 * 卡片上的图标兼作收集开关：亮着是已收集（已结识、已种植、已到访……），灰的是还没有，点图标切换。不知道（`null`）时是
 * 浅色的，不能点。取代原来卡片右上角的打勾按钮；`className` 沿用原来图标框的样式。
 */
export function CollectIcon({
  checked,
  label,
  tooltip = label,
  onToggle,
  className,
  children,
}: {
  checked: boolean | null;
  label: string;
  tooltip?: string;
  onToggle: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked ?? undefined}
      disabled={checked === null}
      aria-label={label}
      data-mp-tooltip={tooltip}
      data-collect-icon={checked === null ? 'unknown' : checked ? 'yes' : 'no'}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={clsx(
        className,
        'relative z-10 [&>*]:transition-[opacity,filter]',
        // 灰的图标悬停时稍微亮一点，提示能点；亮的图标悬停时稍微暗一点
        checked === null ? '[&>*]:opacity-50' : checked ? 'cursor-pointer hover:[&>*]:opacity-80' : 'cursor-pointer [&>*]:grayscale [&>*]:opacity-40 hover:[&>*]:opacity-70',
      )}
    >
      {children}
    </button>
  );
}

/** 卡片列表上方的一行说明：图标亮着是什么意思、怎么切换。不知道收集了哪些时（`known`）没有亮的，也不能点 */
export function CollectIconHint({ known, children }: { known: boolean; children: ReactNode }) {
  return known && (
    <p className="text-caption text-text-muted" data-collect-icon-hint>
      {children}
    </p>
  );
}
