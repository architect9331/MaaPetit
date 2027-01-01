import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  LEGAL_CHANGE_RELEASES,
  LEGAL_PROTOCOL_LIST,
  LEGAL_PROTOCOLS,
  REQUIRED_TELEMETRY_CONSENT_VERSION,
  buildCurrentLegalConsent,
  getPendingLegalUpdates,
  hasAcceptedRequiredLegal,
  hasValidTelemetryConsent,
  normalizeLegalConsent,
} from '@/constants/legalProtocols';
import { computeWelcomeHash } from '@/utils/welcomeHash';
import { buildDocsUrl } from '@/utils/docsLinks';

describe('legalProtocols consent model', () => {
  it('builds a valid current consent record that passes required and telemetry checks', () => {
    const consent = buildCurrentLegalConsent(1766900000000);
    expect(consent.confirmedAt).toBe(1766900000000);
    expect(consent.telemetryConsentVersion).toBe(REQUIRED_TELEMETRY_CONSENT_VERSION);
    expect(hasAcceptedRequiredLegal(consent)).toBe(true);
    expect(hasValidTelemetryConsent(consent)).toBe(true);
    const pending = getPendingLegalUpdates(consent);
    expect(pending.isLegacyMigration).toBe(false);
    expect(pending.changedDocs).toEqual([]);
    expect(pending.needsAgreementConsent).toBe(false);
    expect(pending.needsPrivacyReadConfirm).toBe(false);
    expect(pending.needsTelemetryReconfirm).toBe(false);
    expect(pending.releases).toEqual([]);
  });

  it('rejects missing, malformed, or outdated consent records', () => {
    expect(hasAcceptedRequiredLegal(undefined)).toBe(false);
    expect(hasValidTelemetryConsent(undefined)).toBe(false);
    expect(normalizeLegalConsent(null)).toBeUndefined();
    expect(normalizeLegalConsent({ confirmedAt: 0, telemetryConsentVersion: 1 })).toBeUndefined();
    expect(normalizeLegalConsent({ confirmedAt: 100, telemetryConsentVersion: -1 })).toBeUndefined();
    expect(normalizeLegalConsent({ confirmedAt: '100', telemetryConsentVersion: 1 })).toBeUndefined();

    const outdated = {
      ...buildCurrentLegalConsent(1766900000000),
      privacyPolicy: { version: '0.9', revisedAt: '2026-12-01' },
    };
    expect(hasAcceptedRequiredLegal(outdated)).toBe(false);
    const pending = getPendingLegalUpdates(outdated);
    expect(pending.changedDocs).toEqual(['privacyPolicy']);
    expect(pending.needsPrivacyReadConfirm).toBe(true);
    expect(pending.needsAgreementConsent).toBe(false);
  });

  it('flags legacy users without legalConsent for full migration and telemetry re-confirmation', () => {
    const pending = getPendingLegalUpdates(undefined);
    expect(pending.isLegacyMigration).toBe(true);
    expect(pending.changedDocs).toEqual(['userAgreement', 'riskDisclaimer', 'privacyPolicy']);
    expect(pending.needsAgreementConsent).toBe(true);
    expect(pending.needsPrivacyReadConfirm).toBe(true);
    expect(pending.needsTelemetryReconfirm).toBe(true);
    expect(pending.affectedTelemetryChannels).toEqual(['diagnostics', 'usage', 'coastal']);
    expect(pending.releases.length).toBe(3);
  });

  it('matches official legal docs routes for Chinese and non-Chinese locales', () => {
    expect(buildDocsUrl(LEGAL_PROTOCOLS.privacyPolicy.docsPath, 'zh-CN')).toBe(
      'https://maapetit.com/docs/manual/privacy-policy/',
    );
    expect(buildDocsUrl(LEGAL_PROTOCOLS.privacyPolicy.docsPath, 'en-US')).toBe(
      'https://maapetit.com/en/docs/manual/privacy-policy/',
    );
    expect(buildDocsUrl(LEGAL_PROTOCOLS.userAgreement.docsPath, 'ja-JP')).toBe(
      'https://maapetit.com/en/docs/manual/user-agreement/',
    );
    expect(buildDocsUrl(LEGAL_PROTOCOLS.riskDisclaimer.docsPath, 'zh-TW')).toBe(
      'https://maapetit.com/docs/manual/risk-disclaimer/',
    );
  });

  it('keeps welcome hash deterministic across callers', () => {
    const sample = 'Welcome to MaaPetit!';
    expect(computeWelcomeHash(sample)).toBe(computeWelcomeHash(sample));
    expect(computeWelcomeHash(sample)).not.toBe(computeWelcomeHash(`${sample} v2`));
  });

  it('includes privacy policy links in all 6 resource/i18n welcome notices', () => {
    const locales: Array<{ file: string; expectedPath: string }> = [
      { file: 'zh_cn.json', expectedPath: 'docs/zh-cn/manual/privacy-policy.md' },
      { file: 'zh_tw.json', expectedPath: 'docs/zh-cn/manual/privacy-policy.md' },
      { file: 'en_us.json', expectedPath: 'docs/en-us/manual/privacy-policy.md' },
      { file: 'ja_jp.json', expectedPath: 'docs/en-us/manual/privacy-policy.md' },
      { file: 'ko_kr.json', expectedPath: 'docs/en-us/manual/privacy-policy.md' },
      { file: 'vi_vn.json', expectedPath: 'docs/en-us/manual/privacy-policy.md' },
    ];
    for (const { file, expectedPath } of locales) {
      const json = JSON.parse(
        readFileSync(new URL(`../../resource/i18n/${file}`, import.meta.url), 'utf8'),
      ) as Record<string, string>;
      expect(json['interface.welcome'], file).toContain(expectedPath);
    }
  });
});

import { getSupportedLanguages, resources } from '@/i18n';

function lookupKey(obj: Record<string, unknown>, key: string): unknown {
  return key.split('.').reduce<unknown>((cur, part) => {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      return (cur as Record<string, unknown>)[part];
    }
    return undefined;
  }, obj);
}

describe('legal i18n keys', () => {
  it('resolves all LEGAL_PROTOCOL_LIST titleKeys and LEGAL_CHANGE_RELEASES summaryKeys in all 6 languages', () => {
    const keys = [
      ...LEGAL_PROTOCOL_LIST.map((p) => p.titleKey),
      ...LEGAL_CHANGE_RELEASES.map((r) => r.summaryKey),
    ];
    for (const lang of getSupportedLanguages()) {
      const translation = resources[lang].translation as Record<string, unknown>;
      for (const key of keys) {
        const value = lookupKey(translation, key);
        expect(typeof value, `${lang} missing ${key}`).toBe('string');
        expect((value as string).trim().length, `${lang} empty ${key}`).toBeGreaterThan(0);
      }
    }
  });
});
