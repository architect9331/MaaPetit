import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import clsx from 'clsx';

export function DisclosureChevron({ expanded }: { expanded?: boolean }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={clsx(
        'size-4 shrink-0 text-text-secondary motion-safe:transition-transform motion-safe:duration-150',
        expanded === undefined ? 'mp-details-chevron' : expanded && 'rotate-90',
      )}
    />
  );
}

export function DisclosureSummary({ className, children, ...props }: ComponentPropsWithoutRef<'summary'>) {
  return (
    <summary
      {...props}
      className={clsx('flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden', className)}
    >
      <DisclosureChevron />
      {children}
    </summary>
  );
}

/** Full-width bottom-of-list toggle shared by ranked lists and detail lists. */
export function DisclosureToggleButton({
  expanded,
  onClick,
  children,
  className,
}: {
  expanded: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className={clsx(
        'mt-1 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-border bg-bg-canvas/70 py-1.5 text-xs font-medium text-text-secondary transition-[border-color,color,background-color] duration-150 hover:border-border-strong hover:bg-bg-hover hover:text-text-primary',
        className,
      )}
    >
      <DisclosureChevron expanded={expanded} />
      <span>{children}</span>
    </button>
  );
}
