import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import legalProtocolsJson from '@resource-data/legal_protocols.json';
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
} from '@/utils/legalProtocols';
import { computeWelcomeHash } from '@/utils/welcomeHash';
import { buildDocsUrl } from '@/utils/docsLinks';
import { getSupportedLanguages, resources } from '@/i18n';

function lookupKey(obj: Record<string, unknown>, key: string): unknown {
  return key.split('.').reduce<unknown>((cur, part) => {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      return (cur as Record<string, unknown>)[part];
    }
    return undefined;
  }, obj);
}

const MONTH_MAP: Record<string, string> = {
  January: '01',
  February: '02',
  March: '03',
  April: '04',
  May: '05',
  June: '06',
  July: '07',
  August: '08',
  September: '09',
  October: '10',
  November: '11',
  December: '12',
};

describe('legalProtocols consent model', () => {
  it('builds a valid current consent record that passes required and telemetry checks', () => {
    const consent = buildCurrentLegalConsent(1766900000000);
    expect(consent.confirmedAt).toBe(1766900000000);
    expect(consent.telemetryConsentVersion).toBe(REQUIRED_TELEMETRY_CONSENT_VERSION);
    expect(hasAcceptedRequiredLegal(consent)).toBe(true);
    expect(hasValidTelemetryConsent(consent)).toBe(true);
    const pending = getPendingLegalUpdates(consent);
    expect(pending.changedDocs).toEqual([]);
    expect(pending.needsAgreementConsent).toBe(false);
    expect(pending.needsPrivacyReadConfirm).toBe(false);
    expect(pending.needsTelemetryReconfirm).toBe(false);
    expect(pending.releases).toEqual([]);
  });

  it('rejects missing, partial, malformed, or outdated consent records for both required and telemetry checks', () => {
    expect(hasAcceptedRequiredLegal(undefined)).toBe(false);
    expect(hasValidTelemetryConsent(undefined)).toBe(false);
    expect(normalizeLegalConsent(null)).toBeUndefined();
    expect(normalizeLegalConsent({ confirmedAt: 0, telemetryConsentVersion: 1 })).toBeUndefined();
    expect(normalizeLegalConsent({ confirmedAt: 100, telemetryConsentVersion: -1 })).toBeUndefined();
    expect(normalizeLegalConsent({ confirmedAt: '100', telemetryConsentVersion: 1 })).toBeUndefined();
    // Partial records missing any of the three mandatory docs must be rejected (matching Rust)
    expect(
      normalizeLegalConsent({
        confirmedAt: 1766900000000,
        telemetryConsentVersion: 1,
        userAgreement: LEGAL_PROTOCOLS.userAgreement,
      }),
    ).toBeUndefined();

    // Outdated doc version must invalidate BOTH required legal AND telemetry consent
    // even when telemetryConsentVersion still matches REQUIRED_TELEMETRY_CONSENT_VERSION
    const outdatedPrivacy = {
      ...buildCurrentLegalConsent(1766900000000),
      privacyPolicy: { version: '0.9', revisedAt: '2026-12-01' },
    };
    expect(hasAcceptedRequiredLegal(outdatedPrivacy)).toBe(false);
    expect(hasValidTelemetryConsent(outdatedPrivacy)).toBe(false);

    const pending = getPendingLegalUpdates(outdatedPrivacy);
    expect(pending.changedDocs).toEqual(['privacyPolicy']);
    expect(pending.needsPrivacyReadConfirm).toBe(true);
    expect(pending.needsAgreementConsent).toBe(false);
    expect(pending.needsTelemetryReconfirm).toBe(true);
    expect(pending.releases.every((r) => r.version === LEGAL_PROTOCOLS[r.docId].version)).toBe(true);

    // Outdated revisedAt alone must also invalidate consent
    const outdatedDate = {
      ...buildCurrentLegalConsent(1766900000000),
      userAgreement: {
        version: LEGAL_PROTOCOLS.userAgreement.version,
        revisedAt: '2026-01-01',
      },
    };
    expect(hasAcceptedRequiredLegal(outdatedDate)).toBe(false);
    expect(hasValidTelemetryConsent(outdatedDate)).toBe(false);

    // Non-privacy agreement update must NOT force telemetry re-confirmation when privacy policy & telemetry version are current
    const uaPending = getPendingLegalUpdates(outdatedDate);
    expect(uaPending.changedDocs).toEqual(['userAgreement']);
    expect(uaPending.needsAgreementConsent).toBe(true);
    expect(uaPending.needsPrivacyReadConfirm).toBe(false);
    expect(uaPending.needsTelemetryReconfirm).toBe(false);
    expect(uaPending.releases.map((r) => r.docId)).toEqual(['userAgreement']);

    // Required legal acceptance is decoupled from optional telemetryConsentVersion:
    // accepting all 3 current docs with telemetryConsentVersion=0 unlocks core app features
    // while keeping optional telemetry disabled until telemetry consent version is current.
    const declinedTelemetry = {
      ...buildCurrentLegalConsent(1766900000000),
      telemetryConsentVersion: 0,
    };
    expect(hasAcceptedRequiredLegal(declinedTelemetry)).toBe(true);
    expect(hasValidTelemetryConsent(declinedTelemetry)).toBe(false);
    expect(getPendingLegalUpdates(declinedTelemetry).needsTelemetryReconfirm).toBe(true);

    // Whitespace-padded doc strings normalize and match consistently with Rust; unsafe integers are rejected
    const padded = normalizeLegalConsent({
      ...buildCurrentLegalConsent(1766900000000),
      userAgreement: {
        version: ` ${LEGAL_PROTOCOLS.userAgreement.version} `,
        revisedAt: ` ${LEGAL_PROTOCOLS.userAgreement.revisedAt} `,
      },
    });
    expect(padded).toBeDefined();
    expect(hasAcceptedRequiredLegal(padded)).toBe(true);
    expect(
      normalizeLegalConsent({
        ...buildCurrentLegalConsent(1766900000000),
        confirmedAt: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toBeUndefined();
    expect(
      hasAcceptedRequiredLegal({
        ...buildCurrentLegalConsent(1766900000000),
        confirmedAt: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toBe(false);
    // Malformed non-string doc fields return false instead of throwing TypeError
    expect(
      hasAcceptedRequiredLegal({
        ...buildCurrentLegalConsent(1766900000000),
        userAgreement: { version: 1 as unknown as string, revisedAt: '2026-12-22' },
      }),
    ).toBe(false);
  });

  it('flags legacy users without legalConsent for full migration and telemetry re-confirmation', () => {
    const pending = getPendingLegalUpdates(undefined);
    expect(pending.changedDocs).toEqual(['userAgreement', 'riskDisclaimer', 'privacyPolicy']);
    expect(pending.needsAgreementConsent).toBe(true);
    expect(pending.needsPrivacyReadConfirm).toBe(true);
    expect(pending.needsTelemetryReconfirm).toBe(true);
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

  it('stays in exact lockstep with zh-cn and en-us legal docs headers and Rust config crate', () => {
    const docs: Array<{ id: keyof typeof LEGAL_PROTOCOLS; zhUrl: URL; enUrl: URL }> = [
      {
        id: 'userAgreement',
        zhUrl: new URL('../../docs/zh-cn/manual/user-agreement.md', import.meta.url),
        enUrl: new URL('../../docs/en-us/manual/user-agreement.md', import.meta.url),
      },
      {
        id: 'riskDisclaimer',
        zhUrl: new URL('../../docs/zh-cn/manual/risk-disclaimer.md', import.meta.url),
        enUrl: new URL('../../docs/en-us/manual/risk-disclaimer.md', import.meta.url),
      },
      {
        id: 'privacyPolicy',
        zhUrl: new URL('../../docs/zh-cn/manual/privacy-policy.md', import.meta.url),
        enUrl: new URL('../../docs/en-us/manual/privacy-policy.md', import.meta.url),
      },
    ];

    for (const { id, zhUrl, enUrl } of docs) {
      const spec = LEGAL_PROTOCOLS[id];
      expect(spec.version).toBe(legalProtocolsJson.documents[id].version);
      expect(spec.revisedAt).toBe(legalProtocolsJson.documents[id].revisedAt);
      expect(
        LEGAL_CHANGE_RELEASES.some(
          (rel) => rel.docId === id && rel.version === spec.version && rel.revisedAt === spec.revisedAt,
        ),
        `LEGAL_CHANGE_RELEASES entry for ${id} ${spec.version}`,
      ).toBe(true);

      const zhContent = readFileSync(zhUrl, 'utf8');
      const zhMatch = zhContent.match(/文本版本\s+([0-9.]+)\s*｜\s*修订日期\s+(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      expect(zhMatch, `zh-cn/${id} header`).not.toBeNull();
      const zhDate = `${zhMatch![2]}-${zhMatch![3].padStart(2, '0')}-${zhMatch![4].padStart(2, '0')}`;
      expect(zhMatch![1], `zh-cn/${id} version`).toBe(spec.version);
      expect(zhDate, `zh-cn/${id} revisedAt`).toBe(spec.revisedAt);

      const enContent = readFileSync(enUrl, 'utf8');
      const enMatch = enContent.match(/Version\s+([0-9.]+)\s*\|\s*Revised\s+([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/);
      expect(enMatch, `en-us/${id} header`).not.toBeNull();
      const enMonth = MONTH_MAP[enMatch![2]];
      expect(enMonth, `en-us/${id} month`).toBeDefined();
      const enDate = `${enMatch![4]}-${enMonth}-${enMatch![3].padStart(2, '0')}`;
      expect(enMatch![1], `en-us/${id} version`).toBe(spec.version);
      expect(enDate, `en-us/${id} revisedAt`).toBe(spec.revisedAt);
    }

    const rustLib = readFileSync(
      new URL('../src-tauri/crates/maapetit-config/src/lib.rs', import.meta.url),
      'utf8',
    );
    expect(rustLib).toContain('include_str!("../../../../../resource/data/legal_protocols.json")');
    expect(rustLib).toContain(
      `pub const REQUIRED_TELEMETRY_CONSENT_VERSION: u64 = ${REQUIRED_TELEMETRY_CONSENT_VERSION};`,
    );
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

describe('legal i18n keys', () => {
  it('resolves all LEGAL_PROTOCOL_LIST titleKeys, LEGAL_CHANGE_RELEASES summaryKeys, and save error key in all 6 languages', () => {
    const keys = [
      ...LEGAL_PROTOCOL_LIST.map((p) => p.titleKey),
      ...LEGAL_CHANGE_RELEASES.map((r) => r.summaryKey),
      'legal.reconfirmTelemetryButton',
      'common.deviceSaveFailed',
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
