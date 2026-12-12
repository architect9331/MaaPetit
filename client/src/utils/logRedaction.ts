import { MXU_EXTERNAL_NOTIFY_ENTRY } from '@/types/specialTasks';

const REDACTED = '***';

export function redactSecretsInText(text: string, secrets: string[]): string {
  if (!text || secrets.length === 0) return text;
  let result = text;
  const sorted = [...secrets].sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    if (secret.length > 0) {
      result = result.split(secret).join(REDACTED);
    }
  }
  return result;
}

/**
 * 生成可写入日志的 pipeline_override。外部通知的标题和正文是用户自由文本，可能含凭据或私人信息，
 * 因此整段隐去（逐字替换对 JSON 转义后的换行、引号和过短文本不可靠）。
 */
export function formatPipelineOverrideForLog(
  entry: string,
  pipelineOverride: string,
  secrets: string[] = [],
): string {
  if (entry === MXU_EXTERNAL_NOTIFY_ENTRY) return REDACTED;
  return redactSecretsInText(pipelineOverride, secrets);
}
