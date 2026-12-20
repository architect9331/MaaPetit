import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import clsx from 'clsx';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger' | 'warning';

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: ReactNode;
  iconOnly?: boolean;
  /** Hide the visible label in compact desktop widths while keeping it for assistive tech. */
  collapseLabel?: boolean;
  loading?: boolean;
  tooltip?: string;
  ariaLabel?: string;
  children?: ReactNode;
  /** Optional visual-only content after the label, such as a count badge. */
  trailing?: ReactNode;
}

/**
 * The single button primitive for page chrome and shared toolbars.
 * Call sites choose a semantic variant instead of assembling their own button classes.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'quiet',
    size = 'md',
    icon,
    iconOnly = false,
    collapseLabel = false,
    loading = false,
    tooltip,
    ariaLabel = iconOnly ? tooltip : undefined,
    trailing,
    className,
    children,
    disabled,
    type = 'button',
    ...props
  },
  ref,
) {
  const renderedIcon = loading ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" /> : icon;
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-label={ariaLabel}
      aria-busy={loading || undefined}
      data-mp-tooltip={tooltip}
      className={clsx(
        'mp-action',
        `mp-action-${variant}`,
        size === 'sm' && 'mp-action-sm',
        iconOnly && 'mp-action-icon',
        className,
      )}
    >
      {renderedIcon}
      {!iconOnly && children !== undefined && (
        <span className={clsx('mp-action-label', Boolean(icon) && collapseLabel && 'mp-action-label-collapse')}>
          {children}
        </span>
      )}
      {trailing}
    </button>
  );
});
