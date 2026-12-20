import { PageHeader } from '@/components/ui/PageFrame';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  Download,
  Eye,
  EyeOff,
  FolderSearch,
  Loader2,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { directoryDisplayName, maskUid } from '@/utils/photoAlbum';
import type { PhotoAlbumAccount } from '@/services/photoAlbumService';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { ActionMenu } from '@/components/ui/ActionMenu';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/StatusBadge';

export interface PhotoAlbumHeaderProps {
  accounts: readonly PhotoAlbumAccount[];
  activeAccount: PhotoAlbumAccount | null;
  revealUid: boolean;
  onToggleRevealUid: () => void;
  onSelectAccount: (uid: string) => void;
  scanning: boolean;
  hasGameDir: boolean;
  displayGameDir: string;
  onRescan: () => void;
  onPickGameDir: () => void;
  exporting: boolean;
  selectedCount: number;
  visibleCount: number;
  onExport: () => void;
}

export function PhotoAlbumHeader({
  accounts,
  activeAccount,
  revealUid,
  onToggleRevealUid,
  onSelectAccount,
  scanning,
  hasGameDir,
  displayGameDir,
  onRescan,
  onPickGameDir,
  exporting,
  selectedCount,
  visibleCount,
  onExport,
}: PhotoAlbumHeaderProps) {
  const { t } = useTranslation();

  const accountOptions = useMemo(
    () =>
      accounts.map((acc) => ({
        value: acc.uid,
        label: `${revealUid ? acc.uid : maskUid(acc.uid)} (${acc.photoCount})`,
      })),
    [accounts, revealUid],
  );

  const exportCount = selectedCount > 0 ? selectedCount : visibleCount;
  const gameDirLabel = displayGameDir ? directoryDisplayName(displayGameDir) : '';
  const exportLabel =
    selectedCount > 0
      ? t('photoAlbum.exportSelected', { count: selectedCount })
      : t('photoAlbum.exportAll', { count: visibleCount });
  const sourceMenuItems = [
    {
      label: t('photoAlbum.rescan'),
      icon: <RefreshCw className={clsx('size-4', scanning && 'animate-spin')} />,
      onSelect: onRescan,
      disabled: scanning || !hasGameDir,
    },
    {
      label: t('photoAlbum.selectGameDir'),
      icon: <FolderSearch className="size-4" />,
      onSelect: onPickGameDir,
    },
  ];

  return (
    <PageHeader
      title={t('photoAlbum.title')}
      context={
        <>
        <StatusBadge
          tone="accent"
          icon={<ShieldCheck className="h-3 w-3 shrink-0" />}
          tooltip={t('photoAlbum.readOnlyTooltip')}
          className="hidden xl:inline-flex"
        >
          {t('photoAlbum.readOnlyBadge')}
        </StatusBadge>
        {activeAccount && (
          <span className="hidden lg:inline text-xs text-text-muted tabular-nums shrink-0">
            {t('photoAlbum.photoCountPill', { count: activeAccount.photoCount })}
          </span>
        )}
        </>
      }
      actions={
        <>
        {accounts.length > 0 && (
          <div className="flex items-center gap-1">
            {accounts.length > 1 ? (
              <SelectDropdown
                value={activeAccount?.uid ?? ''}
                options={accountOptions}
                onChange={onSelectAccount}
                ariaLabel={t('photoAlbum.accountSelectLabel')}
                triggerLeading={<UserRound className="h-3.5 w-3.5 text-text-muted shrink-0" />}
                triggerClassName="!text-body !px-2.5"
                minMenuWidth={180}
              />
            ) : (
              <span className="inline-flex items-center gap-1.5 h-[var(--mp-control-height)] px-2.5 rounded-md border border-border bg-bg-elevated text-body font-mono text-text-secondary tabular-nums">
                <UserRound className="h-3.5 w-3.5 text-text-muted shrink-0" />
                <span>{revealUid ? activeAccount?.uid : maskUid(activeAccount?.uid ?? '')}</span>
              </span>
            )}
            <Button
              variant="quiet"
              iconOnly
              icon={revealUid ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              ariaLabel={revealUid ? t('photoAlbum.hideUid') : t('photoAlbum.showUid')}
              tooltip={revealUid ? t('photoAlbum.hideUid') : t('photoAlbum.showUid')}
              onClick={onToggleRevealUid}
            />
          </div>
        )}

        <ActionMenu
          label={gameDirLabel || t('photoAlbum.selectGameDir')}
          tooltip={displayGameDir || t('photoAlbum.selectGameDir')}
          icon={<FolderSearch className="h-3.5 w-3.5" />}
          items={sourceMenuItems}
          showLabel
          collapseLabel
        />

        <Button
          variant="primary"
          icon={exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          collapseLabel
          tooltip={exportLabel}
          ariaLabel={exportLabel}
          disabled={exporting || !activeAccount || exportCount === 0}
          onClick={onExport}
        >
          {exportLabel}
        </Button>
        </>
      }
    />
  );
}
