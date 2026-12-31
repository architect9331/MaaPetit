import * as semver from 'semver';

/**
 * 判断是否为非正式版本（不进行自动更新）
 * 非正式版本定义：
 * - 版本号为 "DEBUG_VERSION"
 * - 版本号包含预发布标签，且不是 beta 或 rc（如 v2.0.2-ci.123、v1.0.0-alpha.1）
 */
export function isDebugVersion(version: string | undefined): boolean {
  if (!version) return false;
  if (version === 'DEBUG_VERSION') return true;

  const normalized = version.replace(/^v/i, '');

  // 优先尝试完整解析（保留预发布标签如 -ci.123、-beta.1）
  const parsed = semver.parse(normalized);
  if (parsed) {
    if (parsed.prerelease.length > 0) {
      const UPDATEABLE_TAGS = ['beta', 'rc'];
      const isUpdateable = parsed.prerelease.some(
        (tag) => typeof tag === 'string' && UPDATEABLE_TAGS.includes(tag),
      );
      return !isUpdateable;
    }
    return false;
  }

  return false;
}

/**
 * 比较版本号（使用 semver 库处理预发布版本）
 * @returns 正数表示 v1 > v2，负数表示 v1 < v2，0 表示相等
 */
export function compareVersions(v1: string, v2: string): number {
  // 移除 v 前缀
  const normalize = (v: string) => v.replace(/^v/i, '');

  const normalized1 = normalize(v1);
  const normalized2 = normalize(v2);

  // 优先尝试直接解析为有效的 semver 版本（保留预发布标签如 -beta.1）
  const valid1 = semver.valid(normalized1);
  const valid2 = semver.valid(normalized2);

  if (valid1 && valid2) {
    // 两个都是有效的 semver 版本，直接比较
    // semver 规范：1.6.0 > 1.6.0-beta.1（正式版大于预发布版）
    return semver.compare(valid1, valid2);
  }

  // 如果有一个不是有效的 semver，尝试用 coerce 解析（会丢失预发布标签）
  const coerced1 = valid1 || semver.coerce(normalized1)?.version;
  const coerced2 = valid2 || semver.coerce(normalized2)?.version;

  if (coerced1 && coerced2) {
    return semver.compare(coerced1, coerced2);
  }

  // 如果 semver 完全无法解析，回退到字符串比较
  return normalized1.localeCompare(normalized2);
}
