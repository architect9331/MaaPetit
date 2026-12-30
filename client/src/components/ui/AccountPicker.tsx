import { useTranslation } from 'react-i18next';
import { SelectDropdown } from './SelectDropdown';

/** 后端列出的账号；uid 为 null 的是没有识别到账号时记的 */
interface RecordAccount {
  key: string;
  uid: string | null;
  is_active: boolean;
}

/** 页面上的记录是哪个账号的，有几个账号时可以换着看。在页头里交给 `PageHeader` 的 `account`，手机上放不下时由它换行 */
export function AccountPicker({ accounts, selected, onSelect }: {
  accounts: readonly RecordAccount[];
  selected: string;
  onSelect: (key: string) => void;
}) {
  const { t } = useTranslation();
  const label = ({ uid, is_active: active }: RecordAccount) => {
    const name = uid === null ? t('cookingWorkbench.accountDefault') : t('cookingWorkbench.accountUid', { uid });
    return active ? `${name} · ${t('cookingWorkbench.accountActive')}` : name;
  };
  if (!accounts.length) return null;
  if (accounts.length === 1) return <span className="font-medium text-text-primary">{label(accounts[0])}</span>;
  return (
    <SelectDropdown
      value={selected}
      options={accounts.map((account) => ({ value: account.key, label: label(account) }))}
      onChange={onSelect}
      ariaLabel={t('cookingWorkbench.accountLabel')}
      minMenuWidth={240}
      align="start"
      className="w-[200px]"
      triggerClassName="mp-control-xs"
    />
  );
}
