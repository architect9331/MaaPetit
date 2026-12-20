/** Mask middle digits of a UID for privacy (`101234567` -> `101***567`). */
export function maskUid(uid: string): string {
  const text = uid.trim();
  if (text.length <= 4) return text;
  if (text.length <= 6) return `${text.slice(0, 2)}***${text.slice(-1)}`;
  return `${text.slice(0, 3)}***${text.slice(-3)}`;
}

/**
 * Mask only the last four digits of a UID (`101234567` -> `10123****`).
 * Used by the statistics page, whose account label can be revealed temporarily
 * with the eye toggle; other surfaces keep the shared middle-digit mask.
 */
export function maskUidTail(uid: string): string {
  const text = uid.trim();
  if (text.length <= 4) return text;
  return `${text.slice(0, -4)}****`;
}

/**
 * Tail-mask UID values embedded in display labels, e.g. `UID 101234567` -> `UID 10123****`
 * and `CN:101234567` -> `CN:10123****`. Pure numeric UID labels are masked as a whole.
 */
export function maskUidTailInText(text: string): string {
  const trimmed = text.trim();
  if (/^\d{5,}$/.test(trimmed)) return maskUidTail(trimmed);
  return text
    .replace(/\b(UID)(\s*[:：]?\s*)(\d{5,})/gi, (_match, tag: string, sep: string, uid: string) => `${tag}${sep}${maskUidTail(uid)}`)
    .replace(/\bCN:(\d{5,})/g, (_match, uid: string) => `CN:${maskUidTail(uid)}`);
}

/**
 * Mask UID values embedded in display labels, e.g. `UID 101234567` -> `UID 101***567`
 * and `CN:101234567` -> `CN:101***567`. Pure numeric UID labels are masked as a whole.
 */
export function maskUidInText(text: string): string {
  const trimmed = text.trim();
  if (/^\d{5,}$/.test(trimmed)) return maskUid(trimmed);
  return text
    .replace(/\b(UID)(\s*[:：]?\s*)(\d{5,})/gi, (_match, tag: string, sep: string, uid: string) => `${tag}${sep}${maskUid(uid)}`)
    .replace(/\bCN:(\d{5,})/g, (_match, uid: string) => `CN:${maskUid(uid)}`);
}
