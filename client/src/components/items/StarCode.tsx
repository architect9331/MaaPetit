import { Copy, Loader2, Navigation } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  getStarVisitUnavailableHintKey,
  startOneClickStarVisit,
  stopStarVisit,
  type StarVisitAvailability,
  type StarVisitState,
} from '@/services/starVisitService';
import { normalizeVisitStarCode } from '@/catalog/starCode';

const codeActionClass = 'inline-flex items-center justify-center gap-1 h-7 px-2 text-xs font-semibold hover:bg-[var(--mp-accent-soft)] transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';

/** 星空码旁边的「一键前往」。用不了时变灰，悬停说明原因 */
export function StarVisitButton({
  rawCode,
  targetLabel,
  active = true,
  starVisit,
  availability,
  stopPropagation = false,
}: {
  rawCode: unknown;
  targetLabel?: string;
  active?: boolean;
  starVisit: StarVisitState;
  availability: StarVisitAvailability;
  stopPropagation?: boolean;
}) {
  const { t } = useTranslation();
  if (!active) return null;
  const visitCode = normalizeVisitStarCode(rawCode);
  if (!visitCode) return null;
  const isVisitingThis = starVisit.phase !== 'idle' && starVisit.targetCode === visitCode;
  const isStoppingThis = isVisitingThis && starVisit.phase === 'stopping';
  const disabled = isVisitingThis ? isStoppingThis : !availability.available;
  const title = isVisitingThis
    ? (isStoppingThis ? t('aggregator.starVisit.statusStopping') : t('aggregator.starVisit.cancelAction'))
    : availability.available
      ? t('aggregator.starVisit.buttonTitle')
      : t(getStarVisitUnavailableHintKey(availability.reason));
  const label = isVisitingThis
    ? (starVisit.phase === 'waiting_response' ? t('aggregator.starVisit.waitingShort') : starVisit.phase === 'stopping' ? t('aggregator.starVisit.stoppingShort') : t('aggregator.starVisit.visitingShort'))
    : t('aggregator.starVisit.action');
  return (
    <button
      type="button"
      data-aggregator-visit-btn={visitCode}
      disabled={disabled}
      onClick={(event) => {
        if (stopPropagation) {
          event.preventDefault();
          event.stopPropagation();
        }
        if (isVisitingThis) stopStarVisit();
        else void startOneClickStarVisit(visitCode, targetLabel);
      }}
      data-mp-tooltip={title}
      aria-label={`${label} ${visitCode}`}
      className={codeActionClass + ' shrink-0 min-w-7 border-s border-[var(--mp-selected-border)]'}
    >
      {isVisitingThis ? <Loader2 className="w-3 h-3 shrink-0 animate-spin" /> : <Navigation className="size-3.5 shrink-0" />}
    </button>
  );
}

/** 一个星空码：点码复制，旁边是「一键前往」。聚合站和愿望单共用 */
export function StarCode({ code, onCopy, targetLabel, active, starVisit, availability }: {
  code: string;
  onCopy: () => void;
  targetLabel?: string;
  active?: boolean;
  starVisit: StarVisitState;
  availability: StarVisitAvailability;
}) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center max-w-full rounded-md bg-[var(--mp-accent-soft)] text-accent overflow-hidden">
      <button type="button" className={codeActionClass + ' min-w-0 tabular-nums'}
        data-mp-tooltip={t('aggregator.copyIdentity')} onClick={onCopy}>
        <Copy className="size-3 shrink-0" /><span className="font-mono truncate">{code}</span>
      </button>
      <StarVisitButton rawCode={code} targetLabel={targetLabel} active={active}
        starVisit={starVisit} availability={availability} />
    </span>
  );
}
