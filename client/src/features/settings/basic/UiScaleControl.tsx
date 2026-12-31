import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Minus, Percent, Plus, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  UI_SCALE_STEP,
  useUiScaleStore,
} from '@/stores/uiScaleStore';
import { Button } from '@/components/ui/Button';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { Slider } from '@/components/ui/Slider';
import { detectPlatform } from '@/utils/paths';

const PRESETS = [50, 80, 100, 125, 150, 200].map(value => ({
  value: String(value), label: `${value}%`,
}));

export function UiScaleControl() {
  const { t } = useTranslation();
  const { percent, error, apply } = useUiScaleStore();
  const rail = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const value = preview ?? percent;
  const zoom = value / percent;

  // Keep the native range in the top layer, outside scrolling/clipping ancestors.
  useLayoutEffect(() => {
    const node = rail.current;
    if (!anchor || !node?.showPopover) return;
    node.popover = 'manual';
    node.showPopover();
    return () => {
      node.hidePopover();
      node.removeAttribute('popover');
    };
  }, [anchor]);

  // Preview locally. Only the final zoom crosses the WebView boundary.
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (!root || !anchor || !rail.current?.matches('[popover]')) return;
    const previous = root.style.zoom;
    root.style.zoom = String(zoom);
    return () => { root.style.zoom = previous; };
  }, [anchor, zoom]);

  return (
    <div className="mp-card @container">
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 @[30rem]:grid-cols-[1fr_minmax(12rem,24rem)_auto]">
        <div className="mp-set-row-label whitespace-nowrap">{t('settings.uiScale')}</div>
        <div className="col-span-2 row-start-2 flex items-center gap-1 @[30rem]:col-span-1 @[30rem]:row-start-auto">
          <Button
            iconOnly
            icon={<Minus size={16} aria-hidden />}
            ariaLabel={t('settings.uiScaleDecrease')}
            disabled={percent <= UI_SCALE_MIN}
            onClick={() => void apply(percent - UI_SCALE_STEP)}
          />
          <div className="min-w-0 flex-1 h-5">
            <div
              ref={rail}
              className="mp-scale-rail flex"
              style={anchor ? {
                top: anchor.top, left: anchor.left, width: anchor.width, zoom: 1 / zoom,
              } : undefined}
            >
              <Slider
                label={t('settings.uiScale')}
                percent
                className="w-full"
                min={UI_SCALE_MIN}
                max={UI_SCALE_MAX}
                step={UI_SCALE_STEP}
                value={value}
                onPointerDown={event => {
                  setAnchor(event.currentTarget.getBoundingClientRect());
                  setPreview(percent);
                }}
                onChange={next => {
                  if (preview === null) void apply(next);
                  else setPreview(next);
                }}
                onPointerUp={event => {
                  if (preview === null) return;
                  void apply(event.currentTarget.valueAsNumber);
                }}
                onLostPointerCapture={() => {
                  setAnchor(null);
                  setPreview(null);
                }}
              />
            </div>
          </div>
          <Button
            iconOnly
            icon={<Plus size={16} aria-hidden />}
            ariaLabel={t('settings.uiScaleIncrease')}
            disabled={percent >= UI_SCALE_MAX}
            onClick={() => void apply(percent + UI_SCALE_STEP)}
          />
          <SelectDropdown
            ariaLabel={t('settings.uiScalePresets')}
            title={t('settings.uiScalePresets')}
            compactTrigger={{ content: <><Percent size={14} /><ChevronDown size={12} /></> }}
            triggerClassName="px-1.5"
            minMenuWidth={112}
            value={String(value)}
            options={PRESETS}
            onChange={next => void apply(Number(next))}
          />
        </div>
        <Button
          size="sm"
          icon={<RotateCcw size={14} aria-hidden />}
          ariaLabel={t('common.reset')}
          tooltip={t('common.reset')}
          onClick={() => void apply(100)}
          disabled={percent === 100 && !error}
        >
          <kbd className="mp-kbd">{detectPlatform() === 'macos' ? '⌘+0' : 'Ctrl+0'}</kbd>
        </Button>
      </div>
      {error && <p role="alert" className="px-4 pb-2.5 text-xs text-error">{t(`settings.${error}`)}</p>}
    </div>
  );
}
