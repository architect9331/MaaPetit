import { useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  UI_SCALE_STEP,
  useUiScaleStore,
} from '@/stores/uiScaleStore';
import { Button } from '@/components/ui/Button';
import { Slider } from '@/components/ui/Slider';
import { detectPlatform } from '@/utils/paths';

const PRESETS = [50, 80, 100, 125, 150, 200];

export function UiScaleControl() {
  const { t } = useTranslation();
  const { percent, error, apply } = useUiScaleStore();
  // Don't resize the viewport under the pointer while the thumb is being dragged.
  const [preview, setPreview] = useState<number | null>(null);
  const value = preview ?? percent;
  return (
    <div className="mp-card @container space-y-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="mp-set-row-label" id="ui-scale-title">{t('settings.uiScale')}</div>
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
      <div className="flex items-center gap-2">
        <Button
          iconOnly
          icon={<Minus size={16} aria-hidden />}
          ariaLabel={t('settings.uiScaleDecrease')}
          disabled={percent <= UI_SCALE_MIN}
          onClick={() => void apply(percent - UI_SCALE_STEP)}
        />
        <Slider
          label={t('settings.uiScale')}
          percent
          className="flex-1"
          min={UI_SCALE_MIN}
          max={UI_SCALE_MAX}
          step={UI_SCALE_STEP}
          value={value}
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setPreview(percent);
          }}
          onChange={next => {
            if (preview === null) void apply(next);
            else setPreview(next);
          }}
          onPointerUp={event => {
            if (preview === null) return;
            setPreview(null);
            void apply(event.currentTarget.valueAsNumber);
          }}
          onLostPointerCapture={() => setPreview(null)}
        />
        <Button
          iconOnly
          icon={<Plus size={16} aria-hidden />}
          ariaLabel={t('settings.uiScaleIncrease')}
          disabled={percent >= UI_SCALE_MAX}
          onClick={() => void apply(percent + UI_SCALE_STEP)}
        />
      </div>
      <div role="group" aria-labelledby="ui-scale-title" className="grid grid-cols-3 @[460px]:grid-cols-6 gap-2">
        {PRESETS.map(preset => (
          <button
            key={preset}
            type="button"
            aria-pressed={value === preset}
            onClick={() => void apply(preset)}
            className="mp-choice min-h-9 justify-center px-2 tabular-nums"
          >
            {preset}%
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-xs text-error">{t(`settings.${error}`)}</p>}
    </div>
  );
}
