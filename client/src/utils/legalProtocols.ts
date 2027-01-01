import legalProtocolsData from '@resource-data/legal_protocols.json';

export interface LegalDocConfirmation {
  version: string;
  revisedAt: string;
}

export interface LegalConsentRecord {
  userAgreement: LegalDocConfirmation;
  riskDisclaimer: LegalDocConfirmation;
  privacyPolicy: LegalDocConfirmation;
  confirmedAt: number;
  telemetryConsentVersion: number;
}

export type LegalDocsPagePath =
  | 'manual/user-agreement/'
  | 'manual/risk-disclaimer/'
  | 'manual/privacy-policy/';

/** First-run setup wizard version (kept at 1 for backward compatibility with existing configs and MCP). */
export const SETUP_VERSION = 1;

/**
 * Required telemetry consent baseline version loaded from `resource/data/legal_protocols.json`.
 * Bump this integer in that shared file ONLY when optional telemetry purposes, fields, or caps
 * materially change so existing users must re-confirm telemetry opt-in before those channels resume.
 */
export const REQUIRED_TELEMETRY_CONSENT_VERSION: number =
  legalProtocolsData.requiredTelemetryConsentVersion;

export type LegalDocId = 'userAgreement' | 'riskDisclaimer' | 'privacyPolicy';
export type LegalChangeImpact = 'agreement' | 'telemetry_scope';

export interface LegalProtocolSpec {
  id: LegalDocId;
  version: string;
  revisedAt: string;
  docsPath: LegalDocsPagePath;
  titleKey: string;
}

/**
 * Single source of truth for the three formal legal documents in `docs/{zh-cn,en-us}/manual/`.
 * Values are loaded from `resource/data/legal_protocols.json` and verified against docs headers in tests.
 */
export const LEGAL_PROTOCOLS: Record<LegalDocId, LegalProtocolSpec> = {
  userAgreement: {
    id: 'userAgreement',
    version: legalProtocolsData.documents.userAgreement.version,
    revisedAt: legalProtocolsData.documents.userAgreement.revisedAt,
    docsPath: legalProtocolsData.documents.userAgreement.docsPath as LegalDocsPagePath,
    titleKey: 'legal.docs.userAgreement',
  },
  riskDisclaimer: {
    id: 'riskDisclaimer',
    version: legalProtocolsData.documents.riskDisclaimer.version,
    revisedAt: legalProtocolsData.documents.riskDisclaimer.revisedAt,
    docsPath: legalProtocolsData.documents.riskDisclaimer.docsPath as LegalDocsPagePath,
    titleKey: 'legal.docs.riskDisclaimer',
  },
  privacyPolicy: {
    id: 'privacyPolicy',
    version: legalProtocolsData.documents.privacyPolicy.version,
    revisedAt: legalProtocolsData.documents.privacyPolicy.revisedAt,
    docsPath: legalProtocolsData.documents.privacyPolicy.docsPath as LegalDocsPagePath,
    titleKey: 'legal.docs.privacyPolicy',
  },
};

export const LEGAL_PROTOCOL_LIST: readonly LegalProtocolSpec[] = [
  LEGAL_PROTOCOLS.userAgreement,
  LEGAL_PROTOCOLS.riskDisclaimer,
  LEGAL_PROTOCOLS.privacyPolicy,
];

export interface LegalChangeRelease {
  docId: LegalDocId;
  version: string;
  revisedAt: string;
  impact: LegalChangeImpact;
  summaryKey: string;
}

/**
 * Registry of material protocol updates surfaced in the re-confirmation dialog.
 * Add a new entry whenever a protocol receives a material update requiring user re-confirmation.
 */
export const LEGAL_CHANGE_RELEASES: readonly LegalChangeRelease[] = [
  {
    docId: 'userAgreement',
    version: '1.0',
    revisedAt: '2026-12-22',
    impact: 'agreement',
    summaryKey: 'legal.changes.userAgreement_1_0',
  },
  {
    docId: 'riskDisclaimer',
    version: '1.0',
    revisedAt: '2026-12-27',
    impact: 'agreement',
    summaryKey: 'legal.changes.riskDisclaimer_1_0',
  },
  {
    docId: 'privacyPolicy',
    version: '1.0',
    revisedAt: '2026-12-28',
    impact: 'telemetry_scope',
    summaryKey: 'legal.changes.privacyPolicy_1_0',
  },
];

function normalizeDocConfirmation(raw: unknown): LegalDocConfirmation | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  const revisedAt = typeof obj.revisedAt === 'string' ? obj.revisedAt.trim() : '';
  if (!version || !revisedAt) return undefined;
  return { version, revisedAt };
}

/**
 * Strictly normalize a persisted `legalConsent` value.
 * Requires a valid positive timestamp, non-negative telemetry version, and all three legal documents;
 * malformed or partial objects fall back to `undefined` (matching Rust `is_valid_legal_consent`).
 */
export function normalizeLegalConsent(raw: unknown): LegalConsentRecord | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const confirmedAt = obj.confirmedAt;
  const telemetryConsentVersion = obj.telemetryConsentVersion;
  if (
    typeof confirmedAt !== 'number' ||
    !Number.isSafeInteger(confirmedAt) ||
    confirmedAt <= 0
  ) {
    return undefined;
  }
  if (
    typeof telemetryConsentVersion !== 'number' ||
    !Number.isSafeInteger(telemetryConsentVersion) ||
    telemetryConsentVersion < 0
  ) {
    return undefined;
  }

  const userAgreement = normalizeDocConfirmation(obj.userAgreement);
  const riskDisclaimer = normalizeDocConfirmation(obj.riskDisclaimer);
  const privacyPolicy = normalizeDocConfirmation(obj.privacyPolicy);
  if (!userAgreement || !riskDisclaimer || !privacyPolicy) {
    return undefined;
  }

  return {
    userAgreement,
    riskDisclaimer,
    privacyPolicy,
    confirmedAt,
    telemetryConsentVersion,
  };
}

function docMatchesCurrent(
  confirmed: LegalDocConfirmation | undefined,
  spec: LegalProtocolSpec,
): boolean {
  return (
    typeof confirmed?.version === 'string' &&
    typeof confirmed?.revisedAt === 'string' &&
    confirmed.version.trim() === spec.version &&
    confirmed.revisedAt.trim() === spec.revisedAt
  );
}

/**
 * True only when all three required legal documents match the current baseline
 * and `confirmedAt` is a positive safe integer.
 * Optional telemetry consent is checked separately via `hasValidTelemetryConsent`
 * so declining or deferring optional telemetry does not block unrelated app features.
 * Mirrors `maapetit_config::has_accepted_required_legal` in Rust.
 */
export function hasAcceptedRequiredLegal(consent?: LegalConsentRecord | null): boolean {
  if (
    !consent ||
    typeof consent.confirmedAt !== 'number' ||
    !Number.isSafeInteger(consent.confirmedAt) ||
    consent.confirmedAt <= 0
  ) {
    return false;
  }
  return (
    docMatchesCurrent(consent.userAgreement, LEGAL_PROTOCOLS.userAgreement) &&
    docMatchesCurrent(consent.riskDisclaimer, LEGAL_PROTOCOLS.riskDisclaimer) &&
    docMatchesCurrent(consent.privacyPolicy, LEGAL_PROTOCOLS.privacyPolicy)
  );
}

/**
 * True only when local settings carry a valid confirmation record for the current baseline
 * (all three current legal documents + current telemetry consent version).
 * Mirrors `maapetit_config::telemetry_consent_valid` in Rust.
 */
export function hasValidTelemetryConsent(consent?: LegalConsentRecord | null): boolean {
  if (!hasAcceptedRequiredLegal(consent) || !consent) return false;
  return (
    typeof consent.telemetryConsentVersion === 'number' &&
    Number.isSafeInteger(consent.telemetryConsentVersion) &&
    consent.telemetryConsentVersion >= REQUIRED_TELEMETRY_CONSENT_VERSION
  );
}

/** Construct a fresh consent record matching the current protocol baseline. */
export function buildCurrentLegalConsent(now = Date.now()): LegalConsentRecord {
  return {
    userAgreement: {
      version: LEGAL_PROTOCOLS.userAgreement.version,
      revisedAt: LEGAL_PROTOCOLS.userAgreement.revisedAt,
    },
    riskDisclaimer: {
      version: LEGAL_PROTOCOLS.riskDisclaimer.version,
      revisedAt: LEGAL_PROTOCOLS.riskDisclaimer.revisedAt,
    },
    privacyPolicy: {
      version: LEGAL_PROTOCOLS.privacyPolicy.version,
      revisedAt: LEGAL_PROTOCOLS.privacyPolicy.revisedAt,
    },
    confirmedAt: Math.max(1, Math.trunc(now)),
    telemetryConsentVersion: REQUIRED_TELEMETRY_CONSENT_VERSION,
  };
}

export interface PendingLegalUpdates {
  changedDocs: LegalDocId[];
  needsAgreementConsent: boolean;
  needsPrivacyReadConfirm: boolean;
  needsTelemetryReconfirm: boolean;
  releases: LegalChangeRelease[];
}

/** Compute which protocol items and telemetry channels require user confirmation. */
export function getPendingLegalUpdates(consent?: LegalConsentRecord | null): PendingLegalUpdates {
  const changedDocs: LegalDocId[] = [];
  for (const spec of LEGAL_PROTOCOL_LIST) {
    if (!docMatchesCurrent(consent?.[spec.id], spec)) {
      changedDocs.push(spec.id);
    }
  }

  const needsAgreementConsent =
    changedDocs.includes('userAgreement') || changedDocs.includes('riskDisclaimer');
  const needsPrivacyReadConfirm = changedDocs.includes('privacyPolicy');
  const telemetryVersionCurrent =
    consent != null &&
    typeof consent.telemetryConsentVersion === 'number' &&
    Number.isSafeInteger(consent.telemetryConsentVersion) &&
    consent.telemetryConsentVersion >= REQUIRED_TELEMETRY_CONSENT_VERSION;
  const needsTelemetryReconfirm = needsPrivacyReadConfirm || !telemetryVersionCurrent;

  const releases = LEGAL_CHANGE_RELEASES.filter((rel) => {
    const spec = LEGAL_PROTOCOLS[rel.docId];
    const matchesCurrentRelease = rel.version === spec.version && rel.revisedAt === spec.revisedAt;
    if (!matchesCurrentRelease) return false;
    return (
      changedDocs.includes(rel.docId) ||
      (needsTelemetryReconfirm && rel.impact === 'telemetry_scope')
    );
  });

  return {
    changedDocs,
    needsAgreementConsent,
    needsPrivacyReadConfirm,
    needsTelemetryReconfirm,
    releases,
  };
}
