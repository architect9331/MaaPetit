import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import type { PageNotice } from '@/components/ui/PageNotices';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { accountName } from '@/records/account';
import { useOldMarks } from '@/records/marks/store';
import { countText } from '@/utils/uiText';

/** For the page of every handbook: whose the marks are that were made before each account had its own. Null when there is nothing to ask (`useOldMarks`) */
export function useOldMarksNotice(): PageNotice | null {
  const { t } = useTranslation();
  const old = useOldMarks();
  if (!old) return null;
  const { accounts, selected, onSelect, count, give, dismiss } = old;
  const label = ({ key, is_active: active }: (typeof accounts)[number]) => (active ? `${accountName(key)} · ${t('cookingWorkbench.accountActive')}` : accountName(key));
  return {
    tone: 'warning',
    text: t('handbook.oldMarks.question'),
    controls: (
      <div className="flex flex-wrap items-center gap-2" data-old-marks="">
        <SelectDropdown
          value={selected ?? ''}
          options={accounts.map((account) => ({ value: account.key, label: label(account) }))}
          onChange={onSelect}
          ariaLabel={t('cookingWorkbench.accountLabel')}
          placeholder={t('handbook.oldMarks.choose')}
          minMenuWidth={200}
          align="start"
          className="w-[200px]"
          triggerClassName="mp-control-xs"
        />
        {selected !== null && <span role="status">{t('handbook.oldMarks.count', { number: countText(count) })}</span>}
        <Button variant="primary" size="sm" disabled={!count} onClick={() => void give()}>{t('handbook.oldMarks.give')}</Button>
        <Button size="sm" onClick={dismiss}>{t('handbook.oldMarks.dismiss')}</Button>
      </div>
    ),
  };
}
