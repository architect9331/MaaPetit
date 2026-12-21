import { useSettingMatch } from '@/components/settings/settingFilter';
import { ActionMenu } from '../ui/ActionMenu';
import { SegmentedButton } from '../ui/Segmented';
import { DisclosureChevron } from '@/components/ui/Disclosure';
import { defaultWebhookBody } from '@/notifications/webhook';
import { NotificationPreview } from './notification/NotificationPreview';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { isTauri } from '@/utils/paths';
import { hasLockedSecrets, isChannelLocked } from '@/utils/lockedSecrets';
import { Plus, QrCode, Send } from 'lucide-react';
import { command } from '@/services/hostClient';
import { openUrl } from '@tauri-apps/plugin-opener';
import clsx from 'clsx';

import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { generateId } from '@/stores/helpers';
import type { ExternalNotificationConfig, QqBotNotificationConfig } from '@/types/config';
import { duplicateChannelIds, inspectChannel } from '@/notifications/channel';
import { availableChannels, channelLabels } from './notification/channelLabels';
import { FishingNotifications, SubscriptionLinks } from './notification/FishingNotifications';
import { QqMarkdownPreview } from './notification/QqMarkdownPreview';
import { ChannelAutomatic } from './notification/ChannelAutomatic';
import { useDesktopNotification } from './notification/useDesktopNotification';
import { useWeixinPanel } from './notification/weixin/useWeixinPanel';
import { SwitchButton } from '@/components/FormControls';
import { HelpTip } from '@/components/ui/HelpTip';
import { reportMarkdownPreview, reportPreview } from '@/services/reportPreview';

import { DeliveryReceipt, LatestDelivery, NotificationHistory } from './notification/DeliveryReceipt';
import { Segmented } from '../ui/Segmented';
import { useNotificationHistory } from './notification/useNotificationHistory';
import { testKey } from '@/utils/notificationDeliveryHistory';
import { testExternalNotification } from '@/utils/sendExternalNotification';

type BindState = {
  phase: 'waiting' | 'scanned' | 'expired' | 'error';
  qrImage: string;
  qrUrl: string;
  message?: string;
};

const bindingLabels = {
  scanned: 'notification.qqBindScanned',
  waiting: 'notification.qqBindWaiting',
  expired: 'notification.qqBindExpired',
  error: 'notification.failedBind',
};

const inputClassName =
  'w-full rounded-md border border-border-strong bg-bg-elevated px-3 py-2 text-xs font-mono text-text-primary placeholder:text-text-muted mp-field';
const labelClassName = 'inline-flex items-center gap-1 text-xs font-semibold text-text-secondary mb-1';

export function NotificationSection() {
  const show = useSettingMatch();
  const { t, i18n } = useTranslation();
  const {
    language,
    externalNotification,
    setExternalNotificationDelivery,
    addExternalNotificationConfig,
    updateExternalNotificationConfig,
    removeExternalNotificationConfig,
    notificationHistory,
    lockedSecrets,
    secretStoreError,
    resetLockedConfigSecrets,
  } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      externalNotification: state.externalNotification,
      setExternalNotificationDelivery: state.setExternalNotificationDelivery,
      addExternalNotificationConfig: state.addExternalNotificationConfig,
      updateExternalNotificationConfig: state.updateExternalNotificationConfig,
      removeExternalNotificationConfig: state.removeExternalNotificationConfig,
      notificationHistory: state.notificationDeliveryHistory,
      lockedSecrets: state.lockedSecrets,
      secretStoreError: state.secretStoreError,
      resetLockedConfigSecrets: state.resetLockedConfigSecrets,
    })),
  );
  const desktop = isTauri();
  const local = useDesktopNotification(desktop, language);
  const deliveryHistory = useNotificationHistory(
    notificationHistory.latest?.source === 'test' ? notificationHistory.latest : null,
    local.testRevision,
  );
  const { delivery, configs } = externalNotification;
  const hasLocked = hasLockedSecrets(lockedSecrets);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resettingLocked, setResettingLocked] = useState(false);
  const [bindStates, setBindStates] = useState<Record<string, BindState>>({});
  // 已配渠道默认折叠为摘要行，新建或未配置/扫码中自动展开
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const pollTimers = useRef<Record<string, ReturnType<typeof setInterval>>>({});
  const mountedRef = useRef(true);
  const bindSeqRef = useRef<Record<string, number>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      Object.values(pollTimers.current).forEach(clearInterval);
      pollTimers.current = {};
    };
  }, []);

  const isChannelExpanded = (config: ExternalNotificationConfig, configured: boolean): boolean => {
    const bindPhase = bindStates[config.id]?.phase;
    if (bindPhase === 'waiting' || bindPhase === 'scanned') return true;
    if (config.id in expandedOverrides) return expandedOverrides[config.id];
    return !configured && (
      config.type === 'qqBot'
      || (config.type === 'customWebhook' && !config.url.trim())
      || (config.type === 'serverChanMax' && !config.sendKey.trim())
    );
  };

  const pinChannelExpanded = (id: string) => {
    setExpandedOverrides((prev) => (prev[id] === true ? prev : { ...prev, [id]: true }));
  };

  const toggleChannelExpanded = (config: ExternalNotificationConfig, configured: boolean) => {
    const next = !isChannelExpanded(config, configured);
    if (!next && bindStates[config.id]) {
      stopBindPolling(config.id);
      setBindStates((prev) => {
        if (!(config.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[config.id];
        return copy;
      });
    }
    setExpandedOverrides((prev) => ({ ...prev, [config.id]: next }));
  };

  const enableDeliveryOnFirstAdd = () => {
    // 首次添加渠道时顺带打开总开关，避免配完却没生效
    if (!delivery.enable) setExternalNotificationDelivery({ enable: true });
  };

  const handleAdd = () => {
    const id = generateId();
    const config: ExternalNotificationConfig = {
      id,
      type: 'customWebhook',
      url: '',
      headers: '',
      body: defaultWebhookBody(),
    };
    addExternalNotificationConfig(config);
    setExpandedOverrides((prev) => ({ ...prev, [id]: true }));
    enableDeliveryOnFirstAdd();
  };

  const handleAddQq = () => {
    const id = generateId();
    const config: ExternalNotificationConfig = {
      id,
      type: 'qqBot',
      format: 'plain',
      appId: '',
      appSecret: '',
      userOpenid: '',
    };
    addExternalNotificationConfig(config);
    setExpandedOverrides((prev) => ({ ...prev, [id]: true }));
    enableDeliveryOnFirstAdd();
  };

  const handleAddServerChanMax = () => {
    const id = generateId();
    const config: ExternalNotificationConfig = {
      id,
      type: 'serverChanMax',
      sendKey: '',
    };
    addExternalNotificationConfig(config);
    setExpandedOverrides((prev) => ({ ...prev, [id]: true }));
    enableDeliveryOnFirstAdd();
  };

  const stopBindPolling = (id: string) => {
    bindSeqRef.current[id] = (bindSeqRef.current[id] ?? 0) + 1;
    const timer = pollTimers.current[id];
    if (timer) {
      clearInterval(timer);
      delete pollTimers.current[id];
    }
  };

  /** 发起 QQ 扫码绑定：拿到二维码后每 2.5 秒轮询，绑定成功即回填凭据到渠道配置。 */
  const startBind = async (config: QqBotNotificationConfig) => {
    if (hasLockedSecrets(useAppStore.getState().lockedSecrets)) return;
    stopBindPolling(config.id);
    const seq = bindSeqRef.current[config.id];
    let start: { sessionId: string; qrUrl: string; qrImage: string };
    try {
      start = await command('qq_bind_start', '/notifications/qq/start');
    } catch (error) {
      if (!mountedRef.current || bindSeqRef.current[config.id] !== seq) return;
      setBindStates((prev) => ({
        ...prev,
        [config.id]: { phase: 'error', qrImage: '', qrUrl: '', message: String(error) },
      }));
      return;
    }
    const stillPresent = useAppStore
      .getState()
      .externalNotification.configs.some((c) => c.id === config.id);
    if (!mountedRef.current || bindSeqRef.current[config.id] !== seq || !stillPresent) return;
    setBindStates((prev) => ({
      ...prev,
      [config.id]: { phase: 'waiting', qrImage: start.qrImage, qrUrl: start.qrUrl },
    }));
    let polling = false;
    const timer = setInterval(() => {
      if (!mountedRef.current || bindSeqRef.current[config.id] !== seq) {
        clearInterval(timer);
        return;
      }
      // 上一轮轮询未返回时跳过本轮，避免慢网络下请求重叠、旧响应覆盖新状态
      if (polling) return;
      polling = true;
      void (async () => {
        let result: {
          state: string;
          message?: string | null;
          appId?: string | null;
          appSecret?: string | null;
          userOpenid?: string | null;
        };
        try {
          result = await command('qq_bind_poll', '/notifications/qq/poll', { sessionId: start.sessionId });
        } catch {
          // 单次轮询失败不中断绑定流程，等下一轮
          return;
        }
        if (!mountedRef.current || bindSeqRef.current[config.id] !== seq) return;
        if (result.state === 'bound' && result.appId && result.appSecret && result.userOpenid) {
          stopBindPolling(config.id);
          const latest = useAppStore
            .getState()
            .externalNotification.configs.find((c) => c.id === config.id);
          if (latest?.type === 'qqBot' && !hasLockedSecrets(useAppStore.getState().lockedSecrets)) {
            updateExternalNotificationConfig(config.id, {
              ...latest,
              appId: result.appId,
              appSecret: result.appSecret,
              userOpenid: result.userOpenid,
            });
          }
          setBindStates((prev) => {
            const next = { ...prev };
            delete next[config.id];
            return next;
          });
          // 绑定成功后自动折叠为单行摘要
          setExpandedOverrides((prev) => ({ ...prev, [config.id]: false }));
        } else if (result.state === 'waiting' || result.state === 'scanned') {
          setBindStates((prev) =>
            prev[config.id]
              ? {
                  ...prev,
                  [config.id]: {
                    ...prev[config.id],
                    phase: result.state as 'waiting' | 'scanned',
                    message: result.message ?? undefined,
                  },
                }
              : prev,
          );
        } else {
          stopBindPolling(config.id);
          setBindStates((prev) => ({
            ...prev,
            [config.id]: {
              phase: result.state === 'expired' ? 'expired' : 'error',
              qrImage: '',
              qrUrl: start.qrUrl,
              message: result.message ?? undefined,
            },
          }));
        }
      })().finally(() => {
        polling = false;
      });
    }, 2500);
    pollTimers.current[config.id] = timer;
  };

  const channelName = (config: ExternalNotificationConfig) => {
    return t(channelLabels[config.type]);
  };

  const { detailLevel, includeFishingStats } = delivery;
  const preview = useMemo(
    () => reportPreview(language, detailLevel, includeFishingStats),
    [language, detailLevel, includeFishingStats],
  );
  const progressPreview = reportPreview(language, detailLevel, includeFishingStats, 'progress');
  const weixin = useWeixinPanel(preview);
  const [previewFormat, setPreviewFormat] = useState<'plain' | 'markdown' | 'json'>('plain');
  const [previewKind, setPreviewKind] = useState<'end' | 'interval' | 'tree'>('end');
  const showDesktop = desktop && local.visible;
  const formatOnly = !show('notification.addDestination') && show('notification.qqFormat');
  const addChannel = { customWebhook: handleAdd, qqBot: handleAddQq, serverChanMax: handleAddServerChanMax };
  const destinations = availableChannels(t, desktop, local.supported).flatMap(({ kind, label }) => {
    if (kind === 'systemNotification') {
      return showDesktop ? [] : [{ id: kind, label, onSelect: local.add }];
    }
    if (kind === 'clawbotLive') return weixin.add ? [weixin.add] : [];
    return [{ id: kind, label, disabled: hasLocked, onSelect: addChannel[kind] }];
  });
  const samples = [
    { kind: 'interval', example: progressPreview, label: t('notificationReport.intervalPreview') },
    { kind: 'tree', example: reportPreview(language, detailLevel, includeFishingStats, 'tree'), label: t('notificationReport.treePreview') },
    { kind: 'end', example: preview, label: t('notificationReport.endPreview') },
  ] as const;
  const duplicates = duplicateChannelIds(configs);
  const channels = configs.map((config, index) => {
    const repeated = configs.some(other => other !== config && other.type === config.type);
    const name = channelName(config);
    const label = repeated ? `${name} #${index + 1}` : name;
    const channelLocked = isChannelLocked(lockedSecrets, config.id, index);
    const { issue, summary } = channelLocked
      ? { issue: undefined, summary: t('notification.lockedChannelSummary') }
      : inspectChannel(config);
    const duplicate = duplicates.has(config.id);
    const configured = !duplicate && !issue;
    const active = desktop && delivery.enable && configured && !channelLocked && config.enabled !== false;
    const subtitle = summary ?? (configured ? t('notification.channelConfigured') : undefined);
    return { config, label, summary: subtitle, channelLocked, configured, issue, active, duplicate };
  });
  const targets = channels.filter(channel => channel.active).map(channel => channel.label);
  if (delivery.enable && local.active) targets.push(t(channelLabels.systemNotification));
  const receivers = delivery.enable && weixin.automatic ? ['ClawBot', ...targets] : targets;

  return (
    <section id="section-notification" className="space-y-3">
      {show() && !desktop && <p className="text-xs text-text-secondary">{t('notification.hiddenFields')}</p>}
      <h2 className="text-base font-bold text-text-primary">{t('settings.nav.notification')}</h2>
      <div hidden={!show('notification.enable')} className="mp-card">
        <div className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('notification.enable')}</span>
              <HelpTip alwaysVisible content={t('notification.enableHint')} />
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('notification.enable')}
              value={delivery.enable}
              onChange={(v) => setExternalNotificationDelivery({ enable: v })}
            />
          </div>
        </div>
      </div>
      <div hidden={!show('notification.enable')} className="space-y-1 text-xs leading-5 text-text-secondary empty:hidden" role="status">
        {delivery.enable && <p className="font-medium text-text-primary">{!desktop ? t('notification.desktopStatus')
          : receivers.length ? t('notification.receivers', { names: receivers.join(' · ') })
          : t('notification.noTargets')}</p>}
        {desktop && weixin.problem && <p className="text-warning">ClawBot · {t(`notification.${weixin.problem}`)}</p>}
      </div>

      <h3 hidden={!show('notification.sendWhenComplete', 'notification.sendWhenError', 'notification.sendWhenStopped')} className="text-sm font-bold text-text-primary">{t('redesign.nav.instances')}</h3>
      <div hidden={!show('notification.sendWhenComplete', 'notification.sendWhenError', 'notification.sendWhenStopped')} className="mp-card">
        <div hidden={!show('notification.sendWhenComplete')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className={clsx('mp-set-row-label', !delivery.enable && '!text-text-muted')}>
              <span>{t('notification.sendWhenComplete')}</span>
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('notification.sendWhenComplete')}
              value={delivery.sendWhenComplete}
              onChange={(v) => setExternalNotificationDelivery({ sendWhenComplete: v })}
              disabled={!delivery.enable}
            />
          </div>
        </div>
        <div hidden={!show('notification.sendWhenError')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className={clsx('mp-set-row-label', !delivery.enable && '!text-text-muted')}>
              <span>{t('notification.sendWhenError')}</span>
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('notification.sendWhenError')}
              value={delivery.sendWhenError}
              onChange={(v) => setExternalNotificationDelivery({ sendWhenError: v })}
              disabled={!delivery.enable}
            />
          </div>
        </div>
        <div hidden={!show('notification.sendWhenStopped')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className={clsx('mp-set-row-label', !delivery.enable && '!text-text-muted')}>
              <span>{t('notification.sendWhenStopped')}</span>
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('notification.sendWhenStopped')}
              value={delivery.sendWhenStopped}
              onChange={(v) => setExternalNotificationDelivery({ sendWhenStopped: v })}
              disabled={!delivery.enable}
            />
          </div>
        </div>
      </div>

      {show('notification.fishing', 'notificationReport.includeFishingStats') && <FishingNotifications whale={delivery.radiantWhale === true}
        onStyleChange={radiantWhale => setExternalNotificationDelivery({ radiantWhale })}
        language={language} enabled={delivery.sendOnRadiantCatch !== false} automatic={delivery.enable}
        targets={desktop ? receivers : undefined}
        onChange={sendOnRadiantCatch => setExternalNotificationDelivery({ sendOnRadiantCatch })}>
        <div className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('notificationReport.includeFishingStats')}</span>
            </div>
          </div>
          <div className="mp-set-row-right">
            <SwitchButton
              ariaLabel={t('notificationReport.includeFishingStats')}
              value={delivery.includeFishingStats}
              onChange={(v) => setExternalNotificationDelivery({ includeFishingStats: v })}
            />
          </div>
        </div>
      </FishingNotifications>}
      {desktop && show() && (
        <>
          <h3 className="text-sm font-bold text-text-primary">{t('redesign.nav.aggregator')}</h3>
          <SubscriptionLinks />
        </>
      )}

      <h3 hidden={!show('notification.reportGroup', 'notificationReport.detailLevel', 'notificationReport.previewTitle', 'notification.qqFormat')} className="text-sm font-bold text-text-primary">{t('notification.reportGroup')}</h3>
      <div hidden={!show('notification.reportGroup', 'notificationReport.detailLevel', 'notificationReport.previewTitle', 'notification.qqFormat')} className="mp-card">
        <div hidden={!show('notification.reportGroup', 'notificationReport.detailLevel')} className="mp-set-row">
          <div className="mp-set-row-left">
            <div className="mp-set-row-label">
              <span>{t('notificationReport.detailLevel')}</span>
            </div>
          </div>
          <div className="mp-set-row-right">
            <Segmented
              semantic="toggle"
              ariaLabel={t('notificationReport.detailLevel')}
              value={delivery.detailLevel}
              onChange={(value) => setExternalNotificationDelivery({ detailLevel: value })}
              options={[
                { value: 'detailed', label: t('notificationReport.detailDetailed') },
                { value: 'compact', label: t('notificationReport.detailCompact') },
              ]}
            />
          </div>
        </div>
        {show('notification.reportGroup', 'notificationReport.previewTitle', 'notification.qqFormat') && <NotificationPreview id="notification-report-preview" title={t('notificationReport.previewTitle')}>
          <p className="text-xs text-text-muted">{t('notificationReport.previewHint')}</p>
          <div className="mp-segmented flex-wrap self-start" role="group" aria-label={t('notification.qqFormat')}>
            {(['plain', 'markdown', 'json'] as const).map(item => (
              <SegmentedButton key={item} active={item === previewFormat}
                onClick={() => setPreviewFormat(item)}>
                {item === 'plain' ? t('notification.qqPlain') : item === 'markdown' ? 'QQ Markdown' : 'Webhook JSON'}
              </SegmentedButton>
            ))}
          </div>
          <div className="mp-segmented flex-wrap self-start" role="group" aria-label={t('notificationReport.previewTitle')}>
            {samples.map(({ kind, label }) => (
              <SegmentedButton key={kind}
                active={kind === previewKind}
                onClick={() => setPreviewKind(kind)}>
                {label}
              </SegmentedButton>
            ))}
          </div>
          {samples.map(({ kind, example, label }) => (
            <figure key={kind} hidden={kind !== previewKind} className="m-0 min-w-0">
              <figcaption className="sr-only">{label}</figcaption>
              <div className="rounded-lg border border-border bg-bg-canvas p-3 text-sm leading-6 text-text-primary">
                {previewFormat === 'markdown' ? (
                  <QqMarkdownPreview markdown={reportMarkdownPreview(example)} />
                ) : (
                  <pre className="whitespace-pre-wrap break-words font-sans">
                    {previewFormat === 'json'
                      ? defaultWebhookBody(example, 2)
                      : [example.title, example.content].join('\n')}
                  </pre>
                )}
              </div>
            </figure>
          ))}
        </NotificationPreview>}
      </div>

      {hasLocked && (
        <div className="mp-card p-4 border border-warning/40 bg-warning/5 space-y-2">
          <div className="text-sm font-semibold text-warning">
            {t('config.lockedSecretsBanner', { count: lockedSecrets.length })}
          </div>
          <p className="text-xs text-text-secondary leading-5">
            {t('config.lockedSecretsDetail')}
            {secretStoreError ? ` (${secretStoreError})` : ''}
          </p>
          {desktop && (
            <div className="pt-1">
              <button
                type="button"
                disabled={resettingLocked || Boolean(secretStoreError)}
                data-mp-tooltip={secretStoreError ?? undefined}
                onClick={() => setShowResetConfirm(true)}
                className="mp-btn mp-btn-sm text-error border-error/40 hover:bg-error/10 disabled:opacity-60"
              >
                {t('config.resetLockedSecretsButton')}
              </button>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={showResetConfirm}
        title={t('config.resetLockedSecretsTitle')}
        message={t('config.resetLockedSecretsConfirm')}
        confirmText={t('config.resetLockedSecretsButton')}
        cancelText={t('common.cancel')}
        destructive
        onCancel={() => setShowResetConfirm(false)}
        onConfirm={() => {
          setShowResetConfirm(false);
          setResettingLocked(true);
          void resetLockedConfigSecrets().finally(() => setResettingLocked(false));
        }}
      />

      <div hidden={!show('notification.addDestination')} className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold text-text-primary">
          {t('notification.channelsTitle', { count: configs.length + Number(desktop && weixin.bound) + Number(showDesktop) })}
        </h3>
        <ActionMenu
          icon={<Plus className="size-4" />}
          label={t('notification.addDestination')}
          showLabel
          variant="secondary"
          items={destinations}
        />
      </div>
      {show('notification.addDestination') && !delivery.enable && !hasLocked && (
        <p className="text-xs text-warning">{t('notification.addWarning')}</p>
      )}

      {show('notification.addDestination') && showDesktop && local.panel}
      {show('notification.addDestination') && desktop && weixin.panel}

      {/* 渠道卡片（已配默认折叠摘要，未配/新建/扫码中自动展开） */}
      {show('notification.addDestination', 'notification.qqFormat') && channels.map(({ config, label, summary, channelLocked, configured, issue, duplicate }, index) => {
        if (formatOnly && config.type !== 'qqBot') return null;
        const formatControls = config.type === 'qqBot' && !duplicate && !channelLocked && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('notification.qqFormat')}>
            <span className="text-xs text-text-secondary">{t('notification.qqFormat')}</span>
            {(['plain', 'markdown'] as const).map((format) => (
              <button
                key={format}
                type="button"
                aria-pressed={(config.format ?? 'plain') === format}
                className={clsx('mp-btn mp-btn-sm', (config.format ?? 'plain') === format && 'mp-btn-selected')}
                onClick={() => updateExternalNotificationConfig(config.id, { ...config, format })}
              >
                {format === 'plain' ? t('notification.qqPlain') : 'Markdown'}
              </button>
            ))}
          </div>
        );
        const channelDelivery = notificationHistory.manual.get(testKey(config));
        const testing = channelDelivery?.result === null;
        const bindState = config.type === 'qqBot' ? bindStates[config.id] : undefined;
        const expanded = !duplicate && !channelLocked && isChannelExpanded(config, configured);
        const statusText = duplicate ? t('notification.duplicateId') : channelLocked ? t('config.lockedBadge')
          : bindState ? t(bindingLabels[bindState.phase])
          : issue && (desktop || issue !== 'missing') ? t(`notification.${issue}`)
          : !desktop ? t('notification.unavailable') : null;

        return (
          <article key={JSON.stringify([config.id, duplicate ? index : null])} className="mp-card">
            <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 flex-1 basis-48 flex items-center gap-3">
                <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-text-primary truncate">
                      {label}
                    </span>
                    {statusText && <span className="text-xs text-warning">{statusText}</span>}
                  </div>
                  <div
                    className={clsx(
                      'text-xs text-text-muted truncate tabular-nums',
                      configured && 'font-mono',
                    )}
                  >
                    {bindState && !channelLocked
                      ? t('notification.qqScanTip')
                      : summary ?? t(desktop ? 'notification.setup' : 'notification.desktopStatus')}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <ChannelAutomatic
                  channel={label}
                  disabled={channelLocked || duplicate}
                  value={!duplicate && config.enabled !== false}
                  onChange={(enabled) => updateExternalNotificationConfig(config.id, { ...config, enabled })}
                />
                {configured && (
                  <button
                    hidden={!expanded}
                    type="button"
                    onClick={() => void testExternalNotification(config, uiLanguage(i18n.resolvedLanguage))}
                    disabled={testing || channelLocked}
                    className="mp-btn mp-btn-sm disabled:opacity-60 [&[hidden]]:!hidden"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{t('notification.sendTest')}{config.type === 'qqBot' && config.format === 'markdown' && ' · Markdown'}</span>
                  </button>
                )}
                {(expanded || (duplicate && !channelLocked)) && (
                  <button
                    type="button"
                    onClick={() => {
                      stopBindPolling(config.id);
                      removeExternalNotificationConfig(config.id, index);
                    }}
                    className="mp-btn mp-btn-sm mp-btn-ghost text-error hover:text-error"
                  >
                    {t('common.delete')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={channelLocked || duplicate}
                  aria-expanded={expanded}
                  onClick={() => toggleChannelExpanded(config, configured)}
                  className="mp-btn mp-btn-sm mp-btn-ghost"
                >
                  <span>{expanded ? t('notification.collapse') : t('notification.edit')}</span>
                  <DisclosureChevron expanded={expanded} />
                </button>
              </div>
            </div>

            {formatOnly && !expanded && formatControls && (
              <div className="px-4 py-4 border-t border-border space-y-3">{formatControls}</div>
            )}
            {expanded && (
              <div className="px-4 py-4 border-t border-border bg-bg-canvas space-y-3">
                {config.type === 'customWebhook' && (
                  <>
                    <div>
                      <label className={labelClassName}>{t('notification.webhookUrl')}</label>
                      <input
                        type="url"
                        value={config.url}
                        onFocus={() => pinChannelExpanded(config.id)}
                        onChange={(e) => {
                          pinChannelExpanded(config.id);
                          updateExternalNotificationConfig(config.id, {
                            ...config,
                            url: e.target.value,
                          });
                        }}
                        disabled={channelLocked || hasLocked}
                        placeholder={
                          channelLocked || hasLocked
                            ? t('config.lockedSecretPlaceholder')
                            : 'https://'
                        }
                        className={inputClassName}
                      />
                    </div>
                    <div>
                      <label className={labelClassName}>{t('notification.webhookHeaders')}</label>
                      <textarea
                        value={config.headers}
                        onChange={(e) =>
                          updateExternalNotificationConfig(config.id, {
                            ...config,
                            headers: e.target.value,
                          })
                        }
                        disabled={channelLocked || hasLocked}
                        placeholder={
                          channelLocked || hasLocked
                            ? t('config.lockedSecretPlaceholder')
                            : t('notification.webhookHeadersPlaceholder')
                        }
                        rows={2}
                        className={inputClassName}
                      />
                    </div>
                    <div>
                      <label className={labelClassName}>
                        <span>{t('notification.webhookBody')}</span>
                        <HelpTip alwaysVisible content={t('notification.webhookBodyHint')} />
                      </label>
                      <textarea
                        value={config.body}
                        onChange={(e) =>
                          updateExternalNotificationConfig(config.id, {
                            ...config,
                            body: e.target.value,
                          })
                        }
                        disabled={channelLocked || hasLocked}
                        placeholder={
                          channelLocked || hasLocked
                            ? t('config.lockedSecretPlaceholder')
                            : undefined
                        }
                        rows={3}
                        className={inputClassName}
                      />
                    </div>
                  </>
                )}

                {config.type === 'serverChanMax' && (
                  <div className="space-y-3">
                    <div>
                      <label className={labelClassName}>
                        <span>{t('notification.serverChanSendKey')}</span>
                      </label>
                      <input
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('notification.serverChanSendKey')}
                        value={config.sendKey}
                        onFocus={() => pinChannelExpanded(config.id)}
                        onChange={(e) => {
                          pinChannelExpanded(config.id);
                          updateExternalNotificationConfig(config.id, {
                            ...config,
                            sendKey: e.target.value,
                          });
                        }}
                        disabled={channelLocked || hasLocked}
                        placeholder={
                          channelLocked || hasLocked
                            ? t('config.lockedSecretPlaceholder')
                            : t('notification.serverChanSendKeyPlaceholder')
                        }
                        className={inputClassName}
                      />
                    </div>
                    <p className="text-xs leading-5 text-text-secondary">
                      {t('notification.serverChanSendKeyHint')}{' '}
                      <button
                        type="button"
                        className="underline underline-offset-2 hover:text-text-primary"
                        onClick={() => {
                          const url = 'https://doc.max.ft07.com/quickstart/';
                          if (isTauri()) void openUrl(url);
                          else window.open(url, '_blank', 'noopener,noreferrer');
                        }}
                      >
                        {t('notification.serverChanDocs')}
                      </button>
                    </p>
                  </div>
                )}

                {config.type === 'qqBot' && (() => {
                  // A new Web binding has complete credentials until the next redacted reload.
                  const bound = configured && !channelLocked;
                  return (
                    <div className="space-y-3">
                      {formatControls}
                      {config.format === 'markdown' && (
                        <p className="text-xs leading-5 text-text-secondary">{t('notification.qqMarkdownHint')}</p>
                      )}
                      {!bindState && (
                        <>
                          <p className="text-xs leading-5 text-text-secondary">
                            {t('notification.qqBindHint')}
                          </p>
                          {bound ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-medium text-success">
                                {t('notification.qqBoundInfo', {
                                  appId: config.appId,
                                  tail: config.userOpenid.slice(-6),
                                })}
                              </span>
                              <button
                                type="button"
                                disabled={channelLocked || hasLocked}
                                onClick={() => void startBind(config)}
                                className="mp-btn mp-btn-sm disabled:opacity-50"
                              >
                                <QrCode className="w-3.5 h-3.5" />
                                <span>{t('notification.qqRebind')}</span>
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={channelLocked || hasLocked}
                              onClick={() => void startBind(config)}
                              className="mp-btn mp-btn-sm disabled:opacity-50"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                              <span>{t('notification.qqBindButton')}</span>
                            </button>
                          )}
                        </>
                      )}

                      {bindState && (
                        <div className="flex flex-wrap items-start gap-5">
                          {(bindState.phase === 'waiting' || bindState.phase === 'scanned') &&
                            bindState.qrImage && (
                              <div className="w-[144px] h-[144px] p-2 rounded-md border border-border-strong bg-white shrink-0 flex items-center justify-center">
                                <img
                                  src={bindState.qrImage}
                                  alt={t('notification.qqScanTip')}
                                  className="w-full h-full object-contain"
                                />
                              </div>
                            )}
                          <div className="flex-1 min-w-[220px] space-y-2">
                            {(bindState.phase === 'waiting' || bindState.phase === 'scanned') && (
                              <>
                                <div className="text-sm font-semibold text-text-primary">
                                  {t('notification.qqScanTip')} ·{' '}
                                  {bindState.phase === 'scanned'
                                    ? t('notification.qqBindScanned')
                                    : t('notification.qqBindWaiting')}
                                </div>
                                <p className="text-xs leading-5 text-text-secondary">
                                  {t('notification.qqBindHint')}
                                </p>
                                {bindState.qrUrl && (
                                  <button
                                    type="button"
                                    onClick={() => isTauri() ? void openUrl(bindState.qrUrl) : void window.open(bindState.qrUrl, '_blank', 'noopener,noreferrer')}
                                    className="mp-btn mp-btn-sm"
                                  >
                                    {t('notification.qqOpenBindPage')}
                                  </button>
                                )}
                              </>
                            )}
                            {bindState.phase === 'expired' && (
                              <>
                                <p className="text-xs text-error">
                                  {t('notification.qqBindExpired')}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => void startBind(config)}
                                  className="mp-btn mp-btn-sm"
                                >
                                  <QrCode className="w-3.5 h-3.5" />
                                  <span>{t('notification.qqBindButton')}</span>
                                </button>
                              </>
                            )}
                            {bindState.phase === 'error' && (
                              <>
                                <p className="text-xs text-error">
                                  {t('notification.qqBindFailed', {
                                    error: bindState.message ?? '',
                                  })}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => void startBind(config)}
                                  className="mp-btn mp-btn-sm"
                                >
                                  <QrCode className="w-3.5 h-3.5" />
                                  <span>{t('notification.qqBindButton')}</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {!duplicate && (testing || (!channelLocked && channelDelivery?.result)) && (
              <div className="px-4 py-2 border-t border-border bg-bg-elevated text-xs text-text-secondary">
                {testing && <div role="status">{t('notification.testSending')}</div>}
                {!channelLocked && channelDelivery?.result && <div><DeliveryReceipt result={channelDelivery.result} /></div>}
              </div>
            )}
          </article>
        );
      })}

      {show('notification.historyTitle') && deliveryHistory.status === 'ready' && <NotificationHistory snapshot={deliveryHistory.snapshot} />}
      {show('notification.historyTitle') && deliveryHistory.status === 'legacy' && <LatestDelivery latest={notificationHistory.latest} />}
      {show('notification.historyTitle') && deliveryHistory.status === 'unavailable' && (
        <p className="text-xs text-text-muted" role="status">{t('notification.historyUnavailable')}</p>
      )}

      <div hidden={!show()} className="mp-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="mp-card-title">{t('notification.botRemoteRedirectTitle')}</h3>
          <p className="text-xs text-text-muted">{t('notification.botRemoteRedirectHint')}</p>
        </div>
        <button
          type="button"
          className="mp-btn mp-btn-sm"
          onClick={() => useAppStore.getState().setSettingsTargetSection('remote#card-bot-control')}
        >
          {t('notification.botRemoteRedirectAction')} →
        </button>
      </div>
    </section>
  );
}
