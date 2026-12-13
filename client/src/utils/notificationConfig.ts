import type {
  AppSettings,
  ExternalNotificationConfig,
  ExternalNotificationSettings,
} from '@/types/config';
import { defaultExternalNotificationSettings } from '@/types/config';
import { generateId } from '@/stores/helpers';
import { decryptSecret } from '@/utils/secretCrypto';

/**
 * 外部通知配置的加载 / 持久化转换。
 *
 * 本模块只读取旧版 enc:v1:。配置服务在桌面 IPC 边界统一加解密 enc:v2:。
 *
 * 加载与迁移的行为定义（与方案 §4.3 对应）：
 * - `externalNotification` 结构完好（对象且 configs 为数组或缺省）：以它为准，忽略旧字段。
 *   其中未知 type 的条目会被过滤；缺失的字符串字段补空字符串；缺失的 delivery 字段用默认值。
 * - `externalNotification` 存在但结构损坏（非对象，或 configs 不是数组）：视为损坏，
 *   记警告日志并回退到旧字段迁移，避免静默丢弃可恢复的旧配置。
 * - 无（完好的）`externalNotification` 且旧 `runResultWebhook` 非空：迁成一条 legacyWebhook，
 *   投递条件默认全开，保持老用户的推送行为。迁移只在内存中进行，保存时只写
 *   `externalNotification`（旧字段不再写出），因此重复启动不会重复迁移，
 *   用户删除迁移出的渠道后也不会复活。
 * - 带 `enc:v1:` 前缀但解密失败的字段：不静默清空，保留前缀后的原始串供用户在设置页
 *   看到并修复，同时记警告日志。
 */
const ENC_PREFIX = 'enc:v1:';
const BASE_KEY = 'MXU-NOTIFICATION';

function buildKey(projectName?: string): string {
  return projectName ? `${BASE_KEY}-${projectName}` : BASE_KEY;
}

function decryptField(stored: string, projectName?: string): string {
  if (!stored) return '';
  if (!stored.startsWith(ENC_PREFIX)) return stored;
  const payload = stored.slice(ENC_PREFIX.length);
  const decrypted = decryptSecret(payload, buildKey(projectName));
  if (!decrypted && payload) {
    // 解密失败（多为配置损坏或手改错误）：保留原始串，不静默清空用户配置
    console.warn('[notification] 敏感字段解密失败，已保留原始值，请在通知设置中检查该渠道配置');
    return payload;
  }
  return decrypted;
}

function mapConfigFields(
  config: ExternalNotificationConfig,
  map: (value: string) => string,
): ExternalNotificationConfig {
  switch (config.type) {
    case 'customWebhook':
      // url / headers / body 都可能内嵌凭据，整体保护
      return { ...config, url: map(config.url), headers: map(config.headers), body: map(config.body) };
    case 'qqBot':
      // 只有 ClientSecret 是凭据；AppID 与 openid 是公开标识，明文保存
      return { ...config, appSecret: map(config.appSecret) };
    case 'legacyWebhook':
      return { ...config, url: map(config.url) };
  }
}

/** 字段级类型校验：手改配置把字段写成数字 / 布尔等错误类型时一律按空字符串处理，
 * 避免错误类型流入 UI 与发送层导致运行时异常（无效字段被隔离，不影响其他渠道）。 */
function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 给运行时字段补默认值并做类型校验，保证 UI 与发送层拿到的都是类型正确的完整对象。 */
export function withFieldDefaults(config: ExternalNotificationConfig): ExternalNotificationConfig {
  // Only persist and dispatch fields belonging to this channel. In particular,
  // qqMarkdown is a per-send payload, never part of the saved configuration.
  const { id } = config;
  switch (config.type) {
    case 'customWebhook':
      return { id, type: config.type, url: asString(config.url), headers: asString(config.headers), body: asString(config.body) };
    case 'qqBot':
      return {
        id, type: config.type,
        format: config.format === 'markdown' ? 'markdown' : 'plain',
        appId: asString(config.appId),
        appSecret: asString(config.appSecret),
        userOpenid: asString(config.userOpenid),
      };
    case 'legacyWebhook':
      return { id, type: config.type, url: asString(config.url) };
  }
}

function normalizeSettings(
  raw: ExternalNotificationSettings | undefined,
  map: (value: string) => string,
): ExternalNotificationSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      delivery: { ...defaultExternalNotificationSettings.delivery },
      configs: [],
    };
  }
  const configs = Array.isArray(raw.configs)
    ? raw.configs
        .filter(
          (c): c is ExternalNotificationConfig =>
            !!c &&
            typeof c === 'object' &&
            (c.type === 'customWebhook' || c.type === 'qqBot' || c.type === 'legacyWebhook'),
        )
        .map((c) =>
          mapConfigFields(
            withFieldDefaults({
              ...c,
              id: typeof c.id === 'string' && c.id ? c.id : generateId(),
            }),
            map,
          ),
        )
    : [];
  return {
    delivery: {
      enable: raw.delivery?.enable ?? false,
      sendWhenComplete: raw.delivery?.sendWhenComplete ?? true,
      sendWhenError: raw.delivery?.sendWhenError ?? true,
      sendWhenStopped: raw.delivery?.sendWhenStopped === true,
      sendOnRadiantCatch: raw.delivery?.sendOnRadiantCatch !== false,
      detailLevel: raw.delivery?.detailLevel === 'compact' ? 'compact' : 'detailed',
      includeFishingStats: raw.delivery?.includeFishingStats !== false,
    },
    configs,
  };
}

/** externalNotification 是否存在但结构损坏（configs 存在却不是数组等）。 */
function isMalformed(raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw !== 'object') return true;
  const configs = (raw as ExternalNotificationSettings).configs;
  return configs !== undefined && !Array.isArray(configs);
}

/**
 * 从落盘的 AppSettings 加载外部通知设置（解密 + 旧配置迁移）。
 * 旧 `runResultWebhook` 仅在没有完好的 externalNotification 时迁成一条 legacyWebhook 配置，
 * 迁移后总开关默认开启，以保持老用户原有的推送行为不变。
 */
export function loadExternalNotificationSettings(
  settings: AppSettings,
  projectName?: string,
): ExternalNotificationSettings {
  if (settings.externalNotification && !isMalformed(settings.externalNotification)) {
    return normalizeSettings(settings.externalNotification, (v) =>
      decryptField(v, projectName),
    );
  }
  if (isMalformed(settings.externalNotification)) {
    console.warn('[notification] externalNotification 配置结构损坏，已回退到旧版推送配置迁移');
  }
  const legacyUrl = asString(settings.runResultWebhook).trim();
  if (legacyUrl) {
    return {
      delivery: { ...defaultExternalNotificationSettings.delivery, enable: true },
      configs: [{ id: generateId(), type: 'legacyWebhook', url: legacyUrl }],
    };
  }
  return {
    delivery: { ...defaultExternalNotificationSettings.delivery },
    configs: [],
  };
}

/** 生成内存快照。写文件前由 configService 调用 Rust 加密。 */
export function serializeExternalNotificationSettings(
  settings: ExternalNotificationSettings,
): ExternalNotificationSettings {
  return normalizeSettings(settings, (v) => v);
}
