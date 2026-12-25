import clsx from 'clsx';
import type { ReactNode } from 'react';

/**
 * 卡片上的图标兼作收集开关：亮着是已收集（已结识、已种植、已到访……），灰的是还没有，点图标切换。
 * 取代原来卡片右上角的打勾按钮；`className` 沿用原来图标框的样式。
 */
export function CollectIcon({
  checked,
  label,
  tooltip = label,
  onToggle,
  className,
  children,
}: {
  checked: boolean;
  label: string;
  tooltip?: string;
  onToggle: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      aria-label={label}
      data-mp-tooltip={tooltip}
      data-collect-icon={checked ? 'yes' : 'no'}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={clsx(
        className,
        'relative z-10 cursor-pointer [&>*]:transition-[opacity,filter]',
        // 灰的图标悬停时稍微亮一点，提示能点；亮的图标悬停时稍微暗一点
        checked ? 'hover:[&>*]:opacity-80' : '[&>*]:grayscale [&>*]:opacity-40 hover:[&>*]:opacity-70',
      )}
    >
      {children}
    </button>
  );
}

/** 卡片列表上方的一行说明：图标亮着是什么意思、怎么切换 */
export function CollectIconHint({ children }: { children: ReactNode }) {
  return (
    <p className="text-caption text-text-muted" data-collect-icon-hint>
      {children}
    </p>
  );
}
