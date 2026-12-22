import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { query } from '@/services/hostClient';
import { useAppStore } from '@/stores/appStore';
import { isWindowsOS } from '@/utils/paths';
import { SelectDropdown, type SelectDropdownOption } from './ui/SelectDropdown';

interface Adapter {
  id: string | null;
  index: number;
  name: string;
  indirectDisplay?: boolean;
}

interface Props {
  label: ReactNode;
  ariaLabel: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}

export function DirectMLDevicePicker({ label, ariaLabel, value, disabled, onChange }: Props) {
  const { t } = useTranslation();
  const windows = useAppStore(state => isWindowsOS(state.backendOS));
  const [revision, refresh] = useState(0);
  const [devices, setDevices] = useState<Adapter[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!windows) return;
    let cancelled = false;
    setFailed(false);
    setDevices(null);
    query<Adapter[]>('directml_adapters', '/system/directml-adapters')
      .then(result => { if (!cancelled) setDevices(result); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [windows, revision]);
  if (!windows) return null;

  const loading = !failed && devices === null;
  const options: SelectDropdownOption[] = [
    { value: 'auto', label: t('optionEditor.directmlAuto') },
    ...(devices ?? []).map(gpu => {
      const unique = devices?.filter(item => item.id === gpu.id).length === 1 ? gpu.id : null;
      const name = gpu.indirectDisplay ? `${t('optionEditor.directmlIndirectDisplay')} · ${gpu.name}` : gpu.name;
      return {
        value: unique ?? `unverified-${gpu.index}`,
        label: `GPU ${gpu.index} - ${name}`,
        disabled: !unique,
        disabledReason: unique ? undefined : t('optionEditor.directmlUnverified'),
      };
    }),
  ];
  // Never silently replace an unavailable explicit selection with automatic probing.
  const missing = !options.some(option => !option.disabled && option.value === value);
  if (missing) {
    options.push({ value, label: loading ? '…' : t('optionEditor.directmlSaved'), disabled: true });
  }
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">{label}</div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1 basis-64">
          <SelectDropdown
            ariaLabel={ariaLabel}
            className="min-w-0 w-full max-w-80"
            minMenuWidth={300}
            value={value}
            options={options}
            onChange={onChange}
            disabled={disabled || loading}
          />
          <button type="button" className="shrink-0 rounded-md p-1.5 text-text-secondary hover:bg-bg-hover disabled:opacity-50"
            aria-label={t('controller.refreshDevices')} title={t('controller.refreshDevices')}
            disabled={disabled || loading} onClick={() => refresh(n => n + 1)}>
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>
      {failed ? (
        <p role="status" className="text-xs text-warning">{t('optionEditor.directmlFailed')}</p>
      ) : devices && (missing || devices.length === 0) && (
        <p role="status" className="text-xs text-warning">
          {missing ? t('optionEditor.directmlMissing') : t('optionEditor.directmlEmpty')}
        </p>
      )}
    </div>
  );
}
