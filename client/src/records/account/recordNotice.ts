/**
 * What the pages say of a record of an account when it is not simply there: that it is still being read, that it cannot be read, that a change was not saved, or that some
 * of it cannot be read. Nobody else has words for that. The record is named as the player knows it, for two of them may stand on one page, and why it was is for the log:
 * what the host or the browser says about it is no answer for a player.
 *
 * What nobody knows a page shows as not known, and not as none: no number (`countText` in `utils/uiText.ts`), nothing as missing, and nothing to tick.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { nameList } from '@/utils/uiText';

export interface RecordNotice {
  /** `wait`: it will be known in a moment */
  readonly tone: 'wait' | 'warning' | 'error';
  readonly text: string;
  /** What is wrong with which record, where others may have the same (`together`) */
  readonly shared?: { readonly wrong: 'reading' | 'unread'; readonly names: readonly string[] };
}

/** What there is to say goes by this, whatever the record is about */
interface Known {
  name: string;
  record: { readonly leftOut: number } | null;
  error: string | null;
  unsaved: string | null;
}

/** The store of any record of an account */
export type AnyRecord = <Answer>(select: (state: Known) => Answer) => Answer;

/** Only what matters most, so there is one line for each record */
function whatIsWrong({ record, error, unsaved }: Known): keyof typeof TONES | null {
  if (error !== null) return 'unread';
  if (unsaved !== null) return 'unsaved';
  if (!record) return 'reading';
  return record.leftOut > 0 ? 'leftOut' : null;
}
const TONES = { reading: 'wait', unread: 'error', unsaved: 'warning', leftOut: 'error' } as const;

const nameOf = (name: string): string => i18n.t(`records.names.${name}`);
const said = (wrong: 'reading' | 'unread', names: readonly string[]): RecordNotice =>
  ({ tone: TONES[wrong], text: i18n.t(`records.${wrong}`, { record: nameList(names) }), shared: { wrong, names } });

/** For a page that shows several records. When the host is slow or out of reach, all of them have the same, and that is one line */
export function together(notices: readonly (RecordNotice | null)[]): readonly RecordNotice[] {
  const lines: RecordNotice[] = [];
  for (const notice of notices) {
    const same = lines.findIndex(({ shared }) => shared && shared.wrong === notice?.shared?.wrong);
    if (notice?.shared && same >= 0) lines[same] = said(notice.shared.wrong, [...lines[same].shared!.names, ...notice.shared.names]);
    else if (notice) lines.push(notice);
  }
  return lines;
}

/** For whoever tells the player by a message, as the store does where no page has a line for it */
export const notSavedText = (name: string): string => i18n.t('records.unsaved', { record: nameOf(name) });

/** Most is read before anybody has read that it is being read: said at once, the page would only jump */
const READING_MS = 400;
function useReadingFor(reading: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!reading) return undefined;
    const timer = setTimeout(() => setLate(true), READING_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [reading]);
  return late;
}

/** For a page that shows this record; null when there is nothing to say of it, or not yet */
export function useRecordNotice(useRecord: AnyRecord): RecordNotice | null {
  useTranslation(); // said anew when another language is chosen
  const name = useRecord((state) => state.name);
  const wrong = useRecord(whatIsWrong);
  const count = useRecord(({ record }) => record?.leftOut ?? 0);
  const late = useReadingFor(wrong === 'reading');
  if (!wrong || (wrong === 'reading' && !late)) return null;
  if (wrong === 'reading' || wrong === 'unread') return said(wrong, [nameOf(name)]);
  return { tone: TONES[wrong], text: i18n.t(`records.${wrong}`, { record: nameOf(name), count }) };
}
