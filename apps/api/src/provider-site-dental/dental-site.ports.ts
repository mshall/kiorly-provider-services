import type { PractitionerGate } from '../provider-sites/provider-sites-public';
import type { I18nText, JourneyState } from '../provider-sites/provider-sites-public';
import type { DBooking, DentalResources, MediaAsset, PaymentRow, PlanVersion, DelegateScope, Window } from './dental-site-core';

/** What the server knows about the site (verified by the resolver, never from the client). */
export interface SiteScope { siteId: string; organizationId: string; branchId: string | null }
/** The Kiorly Dental practice behind the site's organisation, and the branches the site may show (empty list = none: a site never falls back to "all"). */
export interface DentalTarget { orgRef: string; branchIds: string[] }

export type ServiceKind = 'CONSULTATION' | 'FOLLOW_UP' | 'TREATMENT_SESSION' | 'URGENT_REQUEST';
export interface DentalService {
  serviceRef: string; kind: ServiceKind; label: I18nText; durationMinutes: number | null; priceMinor: number; currency: string; depositMinor: number;
  /** Published preparation text approved by the practice. */
  preparation: I18nText | null;
  specialty: string | null; chairCapabilities: string[]; equipmentKinds: string[]; branchIds: string[];
  publicListed: boolean; bookableOnline: boolean; acceptMode: 'INSTANT' | 'REQUEST'; paused: boolean;
  cancellationCutoffHours: number; cancellationText: I18nText | null; insurers: string[];
}
export interface DentalPractitioner {
  practitionerRef: string; name: I18nText; role: string; specialties: string[]; languages: string[]; branchIds: string[];
  /** Credential verified by the practice AND the practitioner agreed to be listed. Both are needed to appear publicly. */
  credentialVerified: boolean; listedPublicly: boolean; photoAssetId: string | null;
}
export interface DentalBranch { branchId: string; name: I18nText; address: I18nText | null; phone: string | null }
export interface PaymentOption { code: 'CASH' | 'CARD' | 'WALLET' | 'BANK_TRANSFER' | 'INSTALMENTS' | 'INSURANCE'; label: I18nText; /** Published terms for instalments: the practice sets them per plan. */ note: I18nText | null }
export interface PlanPolicy { plansAfterExamination: boolean; depositPolicy: I18nText | null; instalmentsAvailable: boolean; revisionPolicy: I18nText | null }
export interface FacilityFacts { branches: DentalBranch[]; team: DentalPractitioner[]; services: DentalService[]; paymentOptions: PaymentOption[]; planPolicy: PlanPolicy; facilityAssetIds: string[] }
export interface FeedbackRow { feedbackId: string; rating: number; text: string | null; authorLabel: string; /** From a completed visit at this practice. */ verified: boolean; state: 'VISIBLE' | 'HIDDEN' | 'PENDING_MODERATION'; at: string; practitionerRef: string | null }

export interface AppointmentSnap {
  appointmentRef: string; branchId: string; serviceRef: string; clinicianId: string; chairId: string; equipmentIds: string[]; start: string; end: string;
  state: 'HELD' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW'; holdExpiresAt: string | null; depositPaidMinor: number;
}
export class DentalBackendError extends Error {
  constructor(readonly code: 'SLOT_TAKEN' | 'NOT_WIRED' | 'NOT_FOUND' | 'UNAVAILABLE' | 'REFUSED' | 'NOT_LINKED', message: string, readonly detail?: Record<string, unknown>) { super(message); }
}
export interface PatientSession { sub: string; sessionRef: string; at: string; procedureLabel: string; state: 'PLANNED' | 'DONE' | 'MISSED' }
export interface PatientConsentRow { consentId: string; kind: 'TREATMENT' | 'MEDIA_PUBLICATION' | 'DATA_SHARING'; planId: string | null; grantedAt: string; withdrawnAt: string | null }
export interface PatientImageRow { assetId: string; kind: MediaAsset['kind']; takenAt: string; approvedForPatient: boolean }

/**
 * The only way the adapter reaches the dental practice system. The production implementation wraps the existing Dental connection (DentalCarePort, the patient link, reviews);
 * tests use a fixture that shares ONE calendar with a reception channel, so a conflict between the site and the desk is a real conflict.
 */
export interface DentalBackend {
  scope(site: SiteScope): Promise<DentalTarget | null>;
  facility(t: DentalTarget): Promise<FacilityFacts>;
  /** Facts for a branch and range. `bookings` includes the clinician's bookings in other branches. Throws NOT_WIRED where the practice system does not offer it yet. */
  resources(t: DentalTarget, branchId: string, from: Date, to: Date): Promise<DentalResources>;
  /** Authoritative: re-runs the clinician + chair + equipment + duration + branch check atomically. Idempotent on `requestKey`. Throws SLOT_TAKEN with conflict codes. */
  hold(t: DentalTarget, i: { requestKey: string; branchId: string; serviceRef: string; clinicianId: string; chairId: string; equipmentIds: string[]; start: string; end: string; ownerRef: string; holdMinutes: number; /** Given by the visitor for this request, so the front desk knows whom to expect. Goes only to the practice system. */ contact?: { name: string; phone: string } }): Promise<AppointmentSnap>;
  confirm(t: DentalTarget, appointmentRef: string): Promise<AppointmentSnap>;
  cancel(t: DentalTarget, appointmentRef: string, reason: string): Promise<AppointmentSnap>;
  appointment(t: DentalTarget, appointmentRef: string): Promise<AppointmentSnap | null>;
  /** Creates a triage item in the practice's worklist. Idempotent on `requestKey`. A receipt, never an appointment. */
  submitUrgent(t: DentalTarget, i: { requestKey: string; branchId: string; serviceRef: string; contact: { name: string; phone: string }; ownerRef: string }): Promise<{ triageRef: string }>;
  depositCheckout(t: DentalTarget, i: { appointmentRef: string; amountMinor: number; ownerRef: string }): Promise<{ reference: string; expiresAt: string; provider: string }>;
  /** Idempotent per appointment and reason. */
  refundDeposit(t: DentalTarget, appointmentRef: string, amountMinor: number, reason: string): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'>;
  feedback(t: DentalTarget): Promise<FeedbackRow[]>;
  followUpEligible(t: DentalTarget, patientRef: string, serviceRef: string): Promise<boolean>;

  // private experience (patient-owned data; every read is tenant- and patient-scoped by the implementation)
  patientRef(t: DentalTarget, sub: string): Promise<string | null>;
  plans(t: DentalTarget, patientRef: string): Promise<PlanVersion[]>;
  payments(t: DentalTarget, patientRef: string): Promise<PaymentRow[]>;
  sessions(t: DentalTarget, patientRef: string): Promise<PatientSession[]>;
  appointments(t: DentalTarget, patientRef: string): Promise<AppointmentSnap[]>;
  consents(t: DentalTarget, patientRef: string): Promise<PatientConsentRow[]>;
  images(t: DentalTarget, patientRef: string): Promise<PatientImageRow[]>;
  decidePlan(t: DentalTarget, i: { patientRef: string; planId: string; version: number; decision: 'ACCEPT' | 'DECLINE'; key: string }): Promise<PlanVersion>;
  startPayment(t: DentalTarget, i: { patientRef: string; planId: string; amountMinor: number; payerSub: string; key: string }): Promise<{ paymentId: string; status: PaymentRow['status']; payUrl: string | null }>;
  /** Delegations the patient granted; empty when none. Only what the grant names is returned. */
  delegateScopes(t: DentalTarget, patientRef: string, delegateSub: string): Promise<{ scopes: DelegateScope[]; expiresAt: string | null } | null>;
}

export interface StoredQuote {
  quoteId: string; siteId: string; organizationId: string; branchId: string | null; actorKey: string; kind: ServiceKind; serviceRef: string; targetBranchId: string;
  clinicianId: string | null; chairId: string | null; equipmentIds: string[]; startsAt: string | null; endsAt: string | null; durationMinutes: number | null;
  totalMinor: number; depositMinor: number; currency: string; acceptMode: 'INSTANT' | 'REQUEST'; cancellationCutoffHours: number; validUntil: string; createdAt: string;
}
export interface SiteRequestRecord {
  requestId: string; siteId: string; organizationId: string; branchId: string | null; correlationId: string; requestKey: string; quoteId: string;
  kind: ServiceKind; serviceRef: string; targetBranchId: string; appointmentRef: string | null; triageRef: string | null; clinicianId: string | null; startsAt: string | null; endsAt: string | null;
  ownerKey: string; ownerKind: 'GUEST' | 'PASSPORT'; contactPhoneHash: string | null; journey: JourneyState; acceptMode: 'INSTANT' | 'REQUEST'; channel: string; commercialSource: string;
  depositMinor: number; currency: string; depositRetainedMinor: number; cancellationCutoffHours: number; version: number; createdAt: string; updatedAt: string;
}
export class DentalStoreConflict extends Error { constructor(readonly id: string) { super(`version conflict: ${id}`); } }
export interface PurgeJob { purgeId: string; assetId: string; organizationId: string; tags: string[]; derivativeIds: string[]; state: 'PENDING' | 'DONE'; attempts: number; createdAt: string; doneAt: string | null }
export interface DentalSiteStore {
  saveQuote(q: StoredQuote): Promise<void>;
  getQuote(quoteId: string): Promise<StoredQuote | null>;
  /** Atomic on (siteId, requestKey): a replay returns the stored record with created=false. */
  createRequest(r: SiteRequestRecord): Promise<{ record: SiteRequestRecord; created: boolean }>;
  getRequest(siteId: string, requestId: string): Promise<SiteRequestRecord | null>;
  findByRequestKey(siteId: string, requestKey: string): Promise<SiteRequestRecord | null>;
  findByAppointment(appointmentRef: string): Promise<SiteRequestRecord | null>;
  /** Optimistic: applies the patch only when `expectedVersion` is current, bumps the version, else throws DentalStoreConflict. */
  updateRequest(requestId: string, expectedVersion: number, patch: Partial<Omit<SiteRequestRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>): Promise<SiteRequestRecord>;
  listOpen(limit: number): Promise<SiteRequestRecord[]>;
  /** Newest first. For the staff worklist. */
  listBySite(siteId: string, limit: number): Promise<SiteRequestRecord[]>;
  // media publication register (organisation scoped)
  putAsset(a: MediaAsset): Promise<void>;
  getAsset(organizationId: string, assetId: string): Promise<MediaAsset | null>;
  listAssets(organizationId: string, assetIds?: readonly string[]): Promise<MediaAsset[]>;
  updateAsset(organizationId: string, assetId: string, expectedVersion: number, patch: Partial<Pick<MediaAsset, 'reviewState' | 'reviewedHash' | 'reviewedBy' | 'reviewedAt' | 'rights' | 'derivatives' | 'contentHash'>>): Promise<MediaAsset>;
  addPurge(j: PurgeJob): Promise<void>;
  listPurges(state: PurgeJob['state'], limit: number): Promise<PurgeJob[]>;
  updatePurge(purgeId: string, patch: Partial<Pick<PurgeJob, 'state' | 'attempts' | 'doneAt'>>): Promise<void>;
}

/** Facts about the site that only the registry knows. */
export interface SiteFacts { siteServes: boolean; canonicalHost: string | null; hostOrigin: 'INCLUDED' | 'CUSTOM' }
export interface MediaPurgePort {
  /** `confirmed: false` leaves the job PENDING for the reconcile loop. Never throws for "not configured". */
  purge(tags: readonly string[], derivativeIds: readonly string[], reason: string, organizationId?: string): Promise<{ confirmed: boolean }>;
}
export interface DentalSiteDeps {
  /** V6 B15: a practitioner is shown on a site only while their affiliation is approved. */
  practitioners: PractitionerGate;
  backend: DentalBackend; store: DentalSiteStore; purger: MediaPurgePort;
  siteFacts(siteId: string): Promise<SiteFacts | null>;
  /** Direct commission is zero unless an explicit agreement says otherwise. */
  directAgreement(organizationId: string): Promise<{ version: string; contracted: boolean; percentBps: number }>;
  now(): Date; newId(prefix: string): string; leadMinutes: number;
}
export type { Window, DBooking };
