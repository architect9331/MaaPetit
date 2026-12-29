import type { CSSProperties, KeyboardEvent } from 'react';
import clsx from 'clsx';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DraggableSyntheticListeners } from '@dnd-kit/core';

import type { AccentInfo } from '@/themes';

/**
 * Accent preview orb, painted the way t3 code paints its theme circles: two radial
 * gradients placed at opposite corners, softened by a blur and scaled up so the blurred
 * edge is cropped away by the parent instead of showing a grey halo.
 *
 * What makes it read as "lit" rather than "filled" is the asymmetry. A centred gradient
 * looks like a flat disc; a highlight at 72% 22% with the second colour pooling at 18% 82%
 * looks like a sphere catching light from one side.
 *
 * Colour mixing happens in `oklab`, not sRGB. Mixing a saturated accent towards
 * transparency in sRGB desaturates through grey, which is why plain `rgb(... / 50%)`
 * gradients look muddy; oklab keeps the hue.
 */

/** Where the light sits, per theme mode. The dark UI mirrors the light position. */
const ORB_LIGHT = {
  light: {
    accentCenter: '72% 22%',
    secondaryCenter: '18% 82%',
    accentOpacity: 72,
    secondaryOpacity: 45,
  },
  dark: {
    accentCenter: '28% 78%',
    secondaryCenter: '82% 18%',
    accentOpacity: 62,
    secondaryOpacity: 45,
  },
} as const;

export type OrbMode = 'light' | 'dark';

export interface AccentOrbColors {
  /** The accent being previewed. */
  accent: string;
  /** The accent's second colour, which pools on the shadow side. */
  secondary?: string;
}

/**
 * The gradient stack for one orb. Kept as a plain function so the same painting can be
 * reused anywhere an accent needs a swatch.
 */
export function accentOrbBackground(
  { accent, secondary }: AccentOrbColors,
  mode: OrbMode,
): string {
  const light = ORB_LIGHT[mode];
  const second = secondary ?? accent;
  return [
    `radial-gradient(circle at ${light.accentCenter} in oklab, ${accent} 0%, color-mix(in oklab, ${accent} ${light.accentOpacity}%, transparent) 28%, transparent 58%)`,
    `radial-gradient(circle at ${light.secondaryCenter} in oklab, color-mix(in oklab, ${second} ${light.secondaryOpacity}%, transparent) 0%, transparent 55%)`,
  ].join(', ');
}

/**
 * The speckle texture from the 露卡果实 (Luka fruit) art: a scattered field of tiny bright
 * dots, a couple of larger sparkles, and a soft top-down gradient that darkens the crown of
 * the sphere.
 *
 * The dots are four dot grids at co-prime spacings. A single grid tiles into a visible
 * weave; overlapping grids whose periods share no common multiple read as scattered. Each
 * grid is also offset differently so the rows do not line up.
 *
 * Everything is a background layer: one paint, no extra elements, and no per-dot nodes.
 */
export function lukaTexture(accent: string, secondary: string): string {
  return [
    // A soft crown shadow so the sphere reads as round rather than flat.
    'linear-gradient(to bottom, rgb(0 0 0 / 0.22), rgb(0 0 0 / 0) 40%, rgb(255 255 255 / 0.16))',
    // Two sparkles, drawn as soft glows in the accent's own colours.
    `radial-gradient(circle at 31% 33% in oklab, ${secondary} 0%, color-mix(in oklab, ${secondary} 50%, transparent) 40%, transparent 66%)`,
    `radial-gradient(circle at 67% 27% in oklab, ${accent} 0%, color-mix(in oklab, ${accent} 45%, transparent) 38%, transparent 64%)`,
    // Scattered glitter: four dot grids, co-prime periods, each offset differently.
    'radial-gradient(circle, rgb(255 255 255 / 0.9) 0 0.6px, transparent 1.1px)',
    'radial-gradient(circle, rgb(255 255 255 / 0.55) 0 0.5px, transparent 1px)',
    'radial-gradient(circle, rgb(255 255 255 / 0.7) 0 0.45px, transparent 0.95px)',
    'radial-gradient(circle, rgb(255 255 255 / 0.35) 0 0.4px, transparent 0.9px)',
  ].join(', ');
}

/** The blurred, over-scaled layer that carries the gradients. */
export function accentOrbLayerStyle(colors: AccentOrbColors, mode: OrbMode): CSSProperties {
  return {
    backgroundImage: accentOrbBackground(colors, mode),
    // Blur melts the two gradients into each other; the parent crops the spill.
    filter: 'blur(3px)',
    transform: 'scale(1.1)',
  };
}

/**
 * The textured variant: the base gradient plus the fruit's glitter.
 *
 * The glitter layers are sized in pixels while the gradients cover the whole orb, so the
 * two need separate `background-size` entries. The four dot grids use 11/17/23/29px
 * periods — co-prime, so they never resynchronise into a visible weave.
 */
export function lukaOrbLayerStyle(colors: AccentOrbColors, mode: OrbMode): CSSProperties {
  const second = colors.secondary ?? colors.accent;
  return {
    backgroundImage: [
      lukaTexture(colors.accent, second),
      accentOrbBackground(colors, mode),
    ].join(', '),
    backgroundSize: [
      '100% 100%', // crown shadow
      '100% 100%', // sparkle
      '100% 100%', // sparkle
      '11px 11px',
      '17px 17px',
      '23px 23px',
      '29px 29px',
      '100% 100%', // base gradient 1
      '100% 100%', // base gradient 2
    ].join(', '),
    backgroundPosition: [
      '0 0',
      '0 0',
      '0 0',
      '0 0',
      '5px 9px',
      '13px 3px',
      '7px 19px',
      '0 0',
      '0 0',
    ].join(', '),
    // Just enough blur to melt the dots into the surface, not enough to erase them.
    filter: 'blur(0.35px)',
    transform: 'scale(1.06)',
  };
}

interface AccentOrbProps {
  accent: AccentInfo;
  mode: OrbMode;
  selected: boolean;
  onSelect: () => void;
  /** Supplying both makes the orb editable: custom accents can be renamed or removed. */
  onEdit?: () => void;
  onDelete?: () => void;
  /** Tabbing order is managed by the grid, so only one orb takes the tab stop. */
  tabIndex?: number;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  dragging?: boolean;
  dragHandle?: {
    setNodeRef: (node: HTMLElement | null) => void;
    listeners: DraggableSyntheticListeners | undefined;
    transform: string | undefined;
    transition: string | undefined;
  };
}

/**
 * One accent choice: a lit orb with its name underneath.
 *
 * The edit and delete buttons are siblings of the radio button, never children: a
 * `role="radio"` that contains other buttons is invalid, and the grid relies on the radio
 * being the only interactive descendant for its roving tab stop.
 */
export function AccentOrb({
  accent,
  mode,
  selected,
  onSelect,
  onEdit,
  onDelete,
  tabIndex = -1,
  onKeyDown,
  dragging = false,
  dragHandle,
}: AccentOrbProps) {
  const { t } = useTranslation();
  const editable = Boolean(onEdit && onDelete);
  const colors = { accent: accent.color, secondary: accent.secondary };
  // The texture comes from the preset, so only the 露卡果实 colours carry it.
  const textured = accent.texture === 'luka';
  return (
    <div
      ref={dragHandle?.setNodeRef}
      style={dragHandle ? { transform: dragHandle.transform, transition: dragHandle.transition } : undefined}
      className={clsx('mp-accent-orb-cell', dragging && 'is-dragging')}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        tabIndex={tabIndex}
        aria-label={accent.label}
        title={accent.label}
        onClick={onSelect}
        className={clsx('mp-accent-orb', selected && 'is-selected')}
        {...(dragHandle?.listeners ?? {})}
      >
        <span aria-hidden="true" className="mp-accent-orb-orb" data-textured={textured ? 'true' : undefined}>
          <span
            className="mp-accent-orb-paint"
            style={textured ? lukaOrbLayerStyle(colors, mode) : accentOrbLayerStyle(colors, mode)}
          />
        </span>
      </button>
      <span aria-hidden="true" className="mp-accent-orb-name">
        {accent.label}
      </span>
      {editable && (
        <span className="mp-accent-orb-actions">
          <button
            type="button"
            aria-label={t('settings.editCustomAccent', '编辑')}
            title={t('settings.editCustomAccent', '编辑')}
            className="mp-accent-orb-action"
            onClick={onEdit}
          >
            <Pencil className="size-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={t('settings.deleteCustomAccent', '删除')}
            title={t('settings.deleteCustomAccent', '删除')}
            className="mp-accent-orb-action hover:!text-error"
            onClick={onDelete}
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </button>
        </span>
      )}
    </div>
  );
}

/** The trailing "add" cell: same footprint as an orb so the grid keeps one rhythm. */
export function AddAccentOrb({ onClick, tabIndex = -1 }: { onClick: () => void; tabIndex?: number }) {
  const { t } = useTranslation();
  return (
    <div className="mp-accent-orb-cell">
      <button
        type="button"
        role="radio"
        aria-checked={false}
        tabIndex={tabIndex}
        aria-label={t('settings.addCustomAccent', '添加')}
        title={t('settings.addCustomAccent', '添加')}
        onClick={onClick}
        className="mp-accent-orb mp-accent-orb-add"
      >
        <span aria-hidden="true" className="mp-accent-orb-orb">
          <Plus className="size-4" />
        </span>
      </button>
      <span aria-hidden="true" className="mp-accent-orb-name">
        {t('settings.addCustomAccent', '添加')}
      </span>
    </div>
  );
}
