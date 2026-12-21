// This boundary alone understands the localized replies from older hosts.
// Never render arbitrary error text received over IPC.
const legacyRecovery = new Map([
  ['微信会话已失效，请解除本地绑定后重新扫码。', 'revoked'],
  ['微信绑定状态无法读写，请检查数据目录权限。', 'recover'],
  ['其他进程正在使用此目录的微信绑定，请退出另一实例后重试。', 'occupied'],
  ['系统凭据库不可用或保存失败，已暂停微信通知。请解锁凭据库后重试。', 'storage'],
  ['微信凭据缺失或版本不兼容，已暂停发送。请检查系统凭据库或清除后重新绑定。', 'repair'],
  ['上次微信凭据操作未完成，已暂停发送。请清理后重新绑定。', 'repair'],
  ['微信绑定已变更，请重新读取。', 'changed'],
]);

const contextWaitingNotes = new Set([
  '仍在等待微信消息，无需重新扫码。',
  '网络暂时中断，正在重试接收。',
]);

function recoveryCode(code: unknown) {
  switch (code) {
    case 'occupied':
    case 'changed':
    case 'revoked':
    case 'storage':
      return code;
    case 'io':
      return 'recover';
    case 'damaged':
    case 'pending':
      return 'repair';
    default:
      return 'unknown';
  }
}

export function recoveryMessage(error: unknown) {
  if (error && typeof error === 'object' && 'code' in error) return recoveryCode(error.code);
  return typeof error === 'string' ? legacyRecovery.get(error) : undefined;
}

export function sessionError(view: { error?: string | null; errorCode?: string | null }) {
  if (view.errorCode === null) return view.error ? 'unknown' : '';
  if (view.errorCode !== undefined) return recoveryCode(view.errorCode);
  return view.error ? recoveryMessage(view.error) ?? 'recover' : '';
}

export function bindingPollMessage(
  stage: string, note?: string, code?: string | null,
): '' | 'retry' | 'wrongChat' {
  if (code !== undefined) {
    if (code === 'retry') return 'retry';
    return code === 'wrong_chat' && stage === 'context' ? 'wrongChat' : '';
  }
  if (!note) return '';
  if (stage === 'context' && !contextWaitingNotes.has(note)) return 'wrongChat';
  return 'retry';
}
