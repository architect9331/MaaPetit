import { ArrowRight } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';

interface SettingsLinkBannerProps {
  text: string;
  actionLabel: string;
  targetSection: string;
}

export function SettingsLinkBanner({
  text,
  actionLabel,
  targetSection,
}: SettingsLinkBannerProps) {
  const setSettingsTargetSection = useAppStore((state) => state.setSettingsTargetSection);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-panel border border-dashed border-accent/35 bg-accent/8 px-3.5 py-2.5 text-xs text-text-secondary">
      <span>{text}</span>
      <button
        type="button"
        onClick={() => setSettingsTargetSection(targetSection)}
        className="mp-btn mp-btn-sm shrink-0 inline-flex items-center gap-1 text-accent hover:text-accent"
      >
        <span>{actionLabel}</span>
        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
