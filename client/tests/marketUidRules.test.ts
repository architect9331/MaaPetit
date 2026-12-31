import { describe, expect, it } from 'vitest';
import { isValidGameUid, keepValidUid } from '@/utils/uid';
import { readPublishDraft } from '@/records/aggregator/publishDrafts';

describe('F3 UID 全入口防截断', () => {
  it('keepValidUid：9 位原样，10 位/含字母整值留空（不 slice）', () => {
    expect(keepValidUid('123456789')).toBe('123456789');
    expect(keepValidUid('1234567890')).toBe('');
    expect(keepValidUid(' 123456789 ')).toBe('123456789');
    expect(keepValidUid('12345abc9')).toBe('');
    expect(keepValidUid('')).toBe('');
    expect(keepValidUid(undefined)).toBe('');
  });
  it('旧语义对照：截断会造出假 9 位号（防回归锚）', () => {
    expect(Array.from('1234567890').slice(0, 9).join('')).toBe('123456789');
    expect(isValidGameUid(keepValidUid('1234567890'))).toBe(true); // 空值合法
  });
  it('草稿含 10 位 UID：恢复后留空并带 uidNeedsReview', () => {
    const raw = { channel: 'shop', names: '商品甲', identity: { starCode: 'AB12CD34', authorName: '示例昵称', authorUid: '1234567890' } };
    const draft = readPublishDraft('shop', raw);
    expect(draft).not.toBeNull();
    expect(draft?.identity?.authorUid).toBe('');
    expect(draft?.uidNeedsReview).toBe(true);
  });
  it('菜价行 10 位 gameUid：恢复留空并标记', () => {
    const raw = { channel: 'vegetable_price', vegetables: [{ starCode: 'AB12CD34', authorName: 'x', gameUid: '1234567890', cropName: '水稻', price: '9', note: '' }] };
    const draft = readPublishDraft('vegetable_price', raw);
    expect(draft && 'vegetables' in draft && draft.vegetables[0].gameUid).toBe('');
    expect(draft?.uidNeedsReview).toBe(true);
  });
  it('正常 9 位草稿：不标记', () => {
    const raw = { channel: 'shop', names: 'a', identity: { starCode: 'AB12CD34', authorName: 'x', authorUid: '123456789' } };
    expect(readPublishDraft('shop', raw)?.uidNeedsReview).toBeUndefined();
  });
});
