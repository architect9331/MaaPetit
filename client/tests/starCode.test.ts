import { describe, expect, it } from 'vitest';
import { isValidStarCode, normalizeAlertStarCode, normalizeStarCode, normalizeVisitStarCode } from '@/catalog/starCode';

describe('a star code', () => {
  it('may be typed with spaces, hyphens and small letters', () => {
    expect(normalizeStarCode(' ab12-cd34 xx ')).toBe('AB12CD34');
    expect([isValidStarCode('AB12CD34'), isValidStarCode('12345678'), isValidStarCode('AB12CD3')]).toEqual([true, false, false]);
  });

  it('keeps its region in a notification, and a wrong one is left out', () => {
    expect(['ab12cd34', 'ASIA-XCRREENR', 'eu-12ab34cd'].map(normalizeAlertStarCode)).toEqual(['AB12CD34', 'ASIA-XCRREENR', 'EU-12AB34CD']);
    expect(['12345678', 'none', ''].map(normalizeAlertStarCode)).toEqual(['', '', '']);
  });

  it('is typed into the game only as the game takes it: normalizes valid 8-char codes and rejects UIDs, wrong lengths, and invalid characters', () => {
    expect(normalizeVisitStarCode('ab12cd34')).toBe('AB12CD34');
    expect(normalizeVisitStarCode('  ＮＱＨＹ２Ｐ８Ｇ ')).toBe('NQHY2P8G');
    expect(normalizeVisitStarCode('12345678')).toBe('');
    expect(normalizeVisitStarCode('AB12CD345')).toBe('');
    expect(normalizeVisitStarCode('AB12CD3')).toBe('');
    expect(normalizeVisitStarCode('AB12-D34')).toBe('');
    expect(normalizeVisitStarCode(null)).toBe('');
    for (const region of ['ASIA', 'USA', 'EUR', 'THM']) {
      expect(normalizeVisitStarCode(` ${region}-ab12CD34 `)).toBe(`${region}-AB12CD34`);
    }
    for (const bad of ['EU-AB12CD34', 'ASIA-12345678', 'USA-AB12CD345', 'ASIA--AB12CD34']) {
      expect(normalizeVisitStarCode(bad)).toBe('');
    }
  });
});
