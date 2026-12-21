/**
 * Pure rules of the imaging marketplace (R-P0-10, FD-R03, FD-R05). No I/O, so every rule is unit tested.
 *
 * `marketplaceDecision` mirrors `marketplaceDecision` in kiorly-radiology/packages/vertical-framework (operating-mode.ts): the marketplace
 * switches at organisation, branch, department and service level are all consulted and the MOST RESTRICTIVE level wins (any one OFF blocks NEW intake and every
 * OFF level is reported). The framework lives in another repository, so the rule is restated here and pinned by unit tests; a shared package is R-P1-9.
 * Work already in progress is never cancelled by a switch (the fixed in-flight policy).
 */

export const IMAGING_FLAG = 'kiorly.radiology_bookings'; // launch-locked (FD-R05); TODO(contracts): becomes a FLAG_KEYS constant once the radiology flags are vendored (vendor/ holds 1.18.0)

/** Closed list, same codes as the 1.19.0 `RadiologyReferralIssued.modality` enum. */
export const MODALITIES = ['XR', 'US', 'CT', 'MR', 'MG', 'DX', 'NM', 'PT', 'FL', 'BMD', 'OPG', 'CBCT', 'CEPH', 'OTHER'] as const;
export type Modality = (typeof MODALITIES)[number];
export const isModality = (v: unknown): v is Modality => typeof v === 'string' && (MODALITIES as readonly string[]).includes(v);
/** Modalities that use ionising radiation: a centre needs a valid radiation licence on file to be listed for them. Ultrasound and MR are not in this set. */
export const IONISING: ReadonlySet<Modality> = new Set<Modality>(['XR', 'CT', 'MG', 'DX', 'NM', 'PT', 'FL', 'BMD', 'OPG', 'CBCT', 'CEPH']);

/**
 * FD-R03 default: self-booking is blocked for EVERY modality (a literal `false`, not a configuration). The Egyptian allow-list is a regulatory input a Kiorly admin
 * sets inside the radiology product, never on Kiorly; Kiorly does not hold or guess it, so the marketplace always asks for a referral.
 */
export const SELF_BOOKING_ALLOWED: Readonly<Record<Modality, false>> = Object.freeze(Object.fromEntries(MODALITIES.map((m) => [m, false])) as Record<Modality, false>);
export const selfBookingAllowed = (m: string): boolean => (SELF_BOOKING_ALLOWED as Record<string, boolean>)[m] === true;

export interface MarketplaceSwitches { organization: boolean; branch: boolean; department: boolean; service: boolean }
export interface MarketplaceCtx { flagOn: boolean; switches: MarketplaceSwitches; /** the centre's radiology product is reachable (a runtime pause, not configuration) */ reachable?: boolean }
export interface MarketplaceDecision { acceptNew: boolean; reasons: string[]; inFlight: { keepExistingAppointments: true; keepUnsettledTransactions: true; keepAuditRecords: true; keepClinicalObligations: true; notifyAffectedPatients: true } }
const IN_FLIGHT = { keepExistingAppointments: true, keepUnsettledTransactions: true, keepAuditRecords: true, keepClinicalObligations: true, notifyAffectedPatients: true } as const;

export function marketplaceDecision(ctx: MarketplaceCtx): MarketplaceDecision {
  const r: string[] = [];
  if (!ctx.flagOn) r.push('MARKETPLACE_FLAG_OFF');
  const s = ctx.switches;
  if (!s.organization) r.push('ORGANIZATION_SWITCH_OFF');
  if (!s.branch) r.push('BRANCH_SWITCH_OFF');
  if (!s.department) r.push('DEPARTMENT_SWITCH_OFF');
  if (!s.service) r.push('SERVICE_SWITCH_OFF');
  if (ctx.reachable === false && r.length === 0) r.push('CENTRE_UNREACHABLE'); // runtime pause only, never a configuration reason
  return { acceptNew: r.length === 0, reasons: r, inFlight: IN_FLIGHT };
}

// ───────── provider verification ─────────
export type Verification = 'NOT_VERIFIED' | 'VERIFIED' | 'EXPIRED' | 'SUSPENDED' | 'REVOKED';
export interface FacilityFacts {
  verification: string; licenceNo?: string | null; licenceValidUntil?: Date | null;
  radiationLicenceNo?: string | null; radiationLicenceValidUntil?: Date | null;
  /** modalities the centre declared; only the verified ones are listable */
  modalities: string[];
}
/** The verification state as it holds NOW: a VERIFIED centre whose facility licence has lapsed is EXPIRED without anyone editing the row. */
export function effectiveVerification(f: Pick<FacilityFacts, 'verification' | 'licenceValidUntil'>, now = new Date()): Verification {
  if (f.verification === 'REVOKED' || f.verification === 'SUSPENDED') return f.verification;
  if (f.verification !== 'VERIFIED' && f.verification !== 'EXPIRED') return 'NOT_VERIFIED';
  if (!f.licenceValidUntil || f.licenceValidUntil.getTime() <= now.getTime()) return 'EXPIRED';
  return 'VERIFIED';
}
/** Modalities a centre may be listed for: centre VERIFIED, and ionising ones only with a radiation licence still valid. */
export function listableModalities(f: FacilityFacts, now = new Date()): Modality[] {
  if (effectiveVerification(f, now) !== 'VERIFIED') return [];
  const radiationOk = !!f.radiationLicenceNo && !!f.radiationLicenceValidUntil && f.radiationLicenceValidUntil.getTime() > now.getTime();
  return [...new Set(f.modalities)].filter(isModality).filter((m) => !IONISING.has(m) || radiationOk);
}

// ───────── referral gate ─────────
export interface ReferralFacts { status: string; modality: string; sub: string; validUntil: Date | null; bookingId?: string | null }
export type ReferralRefusal = 'REFERRAL_REQUIRED' | 'REFERRAL_NOT_FOUND' | 'REFERRAL_NOT_ISSUED' | 'REFERRAL_EXPIRED' | 'REFERRAL_MODALITY_MISMATCH' | 'REFERRAL_ALREADY_BOOKED';
/** Fail closed. `null` = allowed. A missing referral is REFERRAL_REQUIRED whenever self-booking is not allowed for that modality (always, FD-R03). */
export function referralRefusal(a: { modality: string; sub: string; referral: ReferralFacts | null | undefined; referralId?: string }, now = new Date()): ReferralRefusal | null {
  if (!a.referralId) return selfBookingAllowed(a.modality) ? null : 'REFERRAL_REQUIRED';
  const r = a.referral;
  if (!r || r.sub !== a.sub) return 'REFERRAL_NOT_FOUND'; // someone else's referral looks exactly like a missing one
  if (r.status !== 'ISSUED') return 'REFERRAL_NOT_ISSUED';
  if (r.validUntil && r.validUntil.getTime() <= now.getTime()) return 'REFERRAL_EXPIRED';
  if (r.modality !== a.modality) return 'REFERRAL_MODALITY_MISMATCH';
  if (r.bookingId) return 'REFERRAL_ALREADY_BOOKED';
  return null;
}

/** The id this referral version carries in the contract: the root for version 1, `<root>:v<N>` later (same convention as lab orders). */
export const referralRoot = (id: string): string => id.replace(/:v\d+$/, '');
