import { describe, expect, it } from 'vitest';
import { maskUid, maskUidInText } from '../src/utils/uid';

describe('uid display masking', () => {
  it('masks middle digits with the shared format', () => {
    expect(maskUid('101234207')).toBe('101***207');
    expect(maskUid('102337')).toBe('10***7');
    expect(maskUid('1234')).toBe('1234');
  });

  it('masks UID values embedded in display labels', () => {
    expect(maskUidInText('UID 101234207')).toBe('UID 101***207');
    expect(maskUidInText('CN:101234207')).toBe('CN:101***207');
    expect(maskUidInText('101234207')).toBe('101***207');
    expect(maskUidInText('默认记录')).toBe('默认记录');
  });
});
