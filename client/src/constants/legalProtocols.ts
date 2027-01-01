export interface LegalDocConfirmation {
  version: string;
  revisedAt: string;
}

export interface LegalConsentRecord {
  userAgreement?: LegalDocConfirmation;
  riskDisclaimer?: LegalDocConfirmation;
  privacyPolicy?: LegalDocConfirmation;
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
 * Required telemetry consent baseline version.
 * Bump this integer ONLY when optional telemetry purposes, fields, or caps materially change
 * so existing users must re-confirm telemetry opt-in before those channels resume.
 */
export const REQUIRED_TELEMETRY_CONSENT_VERSION = 1;

export type LegalDocId = 'userAgreement' | 'riskDisclaimer' | 'privacyPolicy';
export type TelemetryChannelId = 'diagnostics' | 'usage' | 'coastal';
export type LegalChangeImpact = 'agreement' | 'privacy_notice' | 'telemetry_scope';

export interface LegalProtocolSpec {
  id: LegalDocId;
  version: string;
  revisedAt: string;
  docsPath: LegalDocsPagePath;
  titleKey: string;
}

/**
 * Single source of truth for the three formal legal documents in `docs/{zh-cn,en-us}/manual/`.
 * Keep `version` and `revisedAt` in exact lockstep with the document headers.
 */
export const LEGAL_PROTOCOLS: Record<LegalDocId, LegalProtocolSpec> = {
  userAgreement: {
    id: 'userAgreement',
    version: '1.0',
    revisedAt: '2026-12-22',
    docsPath: 'manual/user-agreement/',
    titleKey: 'legal.docs.userAgreement',
  },
  riskDisclaimer: {
    id: 'riskDisclaimer',
    version: '1.0',
    revisedAt: '2026-12-27',
    docsPath: 'manual/risk-disclaimer/',
    titleKey: 'legal.docs.riskDisclaimer',
  },
  privacyPolicy: {
    id: 'privacyPolicy',
    version: '1.0',
    revisedAt: '2026-12-28',
    docsPath: 'manual/privacy-policy/',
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
  affectedTelemetryChannels?: readonly TelemetryChannelId[];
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
    affectedTelemetryChannels: ['diagnostics', 'usage', 'coastal'],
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
 * Malformed or partial objects without a valid positive timestamp fall back to `undefined`.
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

  const record: LegalConsentRecord = {
    confirmedAt,
    telemetryConsentVersion,
  };
  const ua = normalizeDocConfirmation(obj.userAgreement);
  const rd = normalizeDocConfirmation(obj.riskDisclaimer);
  const pp = normalizeDocConfirmation(obj.privacyPolicy);
  if (ua) record.userAgreement = ua;
  if (rd) record.riskDisclaimer = rd;
  if (pp) record.privacyPolicy = pp;
  return record;
}

function docMatchesCurrent(
  confirmed: LegalDocConfirmation | undefined,
  spec: LegalProtocolSpec,
): boolean {
  return confirmed?.version === spec.version && confirmed?.revisedAt === spec.revisedAt;
}

/** True only when all three required legal documents match the current baseline and have a valid timestamp. */
export function hasAcceptedRequiredLegal(consent?: LegalConsentRecord | null): boolean {
  if (!consent || consent.confirmedAt <= 0) return false;
  return (
    docMatchesCurrent(consent.userAgreement, LEGAL_PROTOCOLS.userAgreement) &&
    docMatchesCurrent(consent.riskDisclaimer, LEGAL_PROTOCOLS.riskDisclaimer) &&
    docMatchesCurrent(consent.privacyPolicy, LEGAL_PROTOCOLS.privacyPolicy) &&
    consent.telemetryConsentVersion >= REQUIRED_TELEMETRY_CONSENT_VERSION
  );
}

/**
 * True only when the local settings carry a valid confirmation record for the current
 * telemetry consent version. Mirrors `maapetit_config::telemetry_consent_valid` in Rust.
 */
export function hasValidTelemetryConsent(consent?: LegalConsentRecord | null): boolean {
  return Boolean(
    consent &&
      consent.confirmedAt > 0 &&
      consent.telemetryConsentVersion >= REQUIRED_TELEMETRY_CONSENT_VERSION,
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
  isLegacyMigration: boolean;
  changedDocs: LegalDocId[];
  needsAgreementConsent: boolean;
  needsPrivacyReadConfirm: boolean;
  needsTelemetryReconfirm: boolean;
  affectedTelemetryChannels: TelemetryChannelId[];
  releases: LegalChangeRelease[];
}

/** Compute which protocol items and telemetry channels require user confirmation. */
export function getPendingLegalUpdates(consent?: LegalConsentRecord | null): PendingLegalUpdates {
  const isLegacyMigration = !consent;
  const changedDocs: LegalDocId[] = [];
  for (const spec of LEGAL_PROTOCOL_LIST) {
    if (!docMatchesCurrent(consent?.[spec.id], spec)) {
      changedDocs.push(spec.id);
    }
  }

  const needsAgreementConsent =
    changedDocs.includes('userAgreement') || changedDocs.includes('riskDisclaimer');
  const needsPrivacyReadConfirm = changedDocs.includes('privacyPolicy');
  const needsTelemetryReconfirm = !hasValidTelemetryConsent(consent);

  const releases = LEGAL_CHANGE_RELEASES.filter(
    (rel) =>
      changedDocs.includes(rel.docId) ||
      (needsTelemetryReconfirm && rel.impact === 'telemetry_scope'),
  );

  const affectedSet = new Set<TelemetryChannelId>();
  if (needsTelemetryReconfirm) {
    for (const rel of releases) {
      for (const ch of rel.affectedTelemetryChannels ?? []) {
        affectedSet.add(ch);
      }
    }
    if (affectedSet.size === 0) {
      affectedSet.add('diagnostics');
      affectedSet.add('usage');
      affectedSet.add('coastal');
    }
  }

  return {
    isLegacyMigration,
    changedDocs,
    needsAgreementConsent,
    needsPrivacyReadConfirm,
    needsTelemetryReconfirm,
    affectedTelemetryChannels: [...affectedSet],
    releases,
  };
}
