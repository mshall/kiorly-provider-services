import type { JourneyState } from '../provider-sites/provider-sites-public';
import type { CareNeed, Eligibility, NursingProviderRow, StaffRecord, VisitRecord } from './nursing-site-core';

/** What the server knows about the site (verified by the resolver, never from the client). */
export interface SiteScope { siteId: string; organizationId: string; branchId: string | null }
/** The nursing providers behind the site: a Nurse edition of Clinic, or a Clinic that employs home nurses. Empty means the site has no nursing service behind it and every call is refused. */
export interface NursingTarget { providerIds: string[]; clinicIds: string[] }

export interface FamilyDecision { allowed: boolean; code: 'OK' | 'PERSON_NOT_AVAILABLE' | 'PERMISSION_NOT_GRANTED' | 'ACTIVE_SUBJECT_REQUIRED'; subjectSub: string | null; subjectKey: string | null }
export interface Charge { reference: string; amountMinor: number; currency: string; expiresAt: string }
export type ChargeState = 'CREATED' | 'CAPTURED' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED' | 'UNKNOWN';

/**
 * The only way the Nursing adapter reaches the rest of the platform. Production wraps the catalogue (providers, fees, coverage districts, home surcharge), the family authority rules,
 * the patient address book and PayService pay links, so there is one catalogue, one family rule set and one payment system. Tests replace it with a fake that shares state.
 */
export interface NursingSiteBackend {
  scope(site: SiteScope): Promise<NursingTarget>;
  listProviders(t: NursingTarget): Promise<NursingProviderRow[]>;
  /** null when the provider is not inside the target: cross-tenant and cross-branch isolation lives here and is asserted by tests. */
  getProvider(t: NursingTarget, providerId: string): Promise<NursingProviderRow | null>;
  /** Creates or refreshes the guest profile (name and phone, nothing else). No Passport account is created. */
  ensureGuest(i: { sub: string; contact: { name: string; phone: string }; locale: string }): Promise<void>;
  /** Re-reads the family authority RIGHT NOW: a revoked, expired or narrower grant answers not allowed. Zero disclosure: an unreachable person looks like a missing one. */
  familyAuthorize(actorSub: string, personKey: string | null, permission: 'BOOK' | 'VIEW' | 'PAY'): Promise<FamilyDecision>;
  /** An address-book entry of this account (or of a dependant they may act for): returns only its district, never the address. */
  addressDistrict(sub: string, addressRef: string): Promise<string | null>;
  createCharge(i: { requestId: string; chargeKey: string; sub: string; providerId: string; clinicId: string; amountMinor: number; currency: string }): Promise<Charge>;
  chargeState(reference: string): Promise<ChargeState>;
  /** Idempotent per `key`: the same key never refunds twice. */
  refund(i: { reference: string; amountMinor: number; key: string; reason: string }): Promise<{ refundedMinor: number }>;
  /** Moves every request of a guest to the verified Passport subject. */
  claimGuest(guestSub: string, sub: string): Promise<number>;
}

export interface StoredQuote {
  quoteId: string; siteId: string; organizationId: string; branchId: string | null; actorKey: string;
  providerId: string; clinicId: string; serviceKind: 'SERVICE' | 'PACKAGE'; serviceRef: string; typeId: string; district: string;
  visits: number; perWeek: number; durationMinutes: number; perVisitServiceMinor: number; serviceTotalMinor: number; travelTotalMinor: number; totalMinor: number; currency: string;
  validUntil: string; createdAt: string;
}
export interface RequestRecord {
  requestId: string; siteId: string; organizationId: string; branchId: string | null; correlationId: string; requestKey: string; quoteId: string | null;
  providerId: string; clinicId: string; serviceKind: 'SERVICE' | 'PACKAGE'; serviceRef: string; typeId: string; district: string; careNeed: CareNeed;
  requesterSub: string; requesterKind: 'SELF' | 'FAMILY' | 'GUEST'; subjectSub: string; subjectKey: string | null; guestSessionHash: string | null; contactPhoneHash: string | null;
  preferredFrom: string; preferredTo: string; durationMinutes: number; visitsTotal: number; perWeek: number;
  addressState: 'NOT_PROVIDED' | 'SECURE_REF'; addressRef: string | null;
  eligibility: Eligibility; eligibilityReason: string | null; scheduleConfirmedAt: string | null;
  journey: JourneyState; channel: string; commercialSource: string;
  quotedPerVisitMinor: number; quotedServiceMinor: number; quotedTravelMinor: number; quotedTotalMinor: number; currency: string;
  paymentRef: string | null; paidMinor: number; refundedMinor: number; claimedAt: string | null; open: boolean;
  version: number; createdAt: string; updatedAt: string;
}
export interface EventRecord { eventKey: string; siteId: string; requestId: string; visitId: string | null; kind: string; actorRef: string; data: Record<string, unknown>; at: string }

export class NursingStoreConflict extends Error { constructor(readonly id: string) { super(`version conflict: ${id}`); } }
export type ClaimResult = { ok: true; visit: VisitRecord } | { ok: false; reason: 'STAFF_CONFLICT' | 'SEQ_ALREADY_ASSIGNED'; conflictingVisitId?: string };

export interface NursingSiteStore {
  saveQuote(q: StoredQuote): Promise<void>;
  getQuote(quoteId: string): Promise<StoredQuote | null>;
  /** Atomic on (siteId, requestKey): a replay returns the stored record with created=false. */
  createRequest(r: RequestRecord): Promise<{ record: RequestRecord; created: boolean }>;
  getRequest(siteId: string, requestId: string): Promise<RequestRecord | null>;
  findByRequestKey(siteId: string, requestKey: string): Promise<RequestRecord | null>;
  /** Optimistic: applies the patch only when `expectedVersion` is current, bumps the version, else throws NursingStoreConflict. */
  updateRequest(requestId: string, expectedVersion: number, patch: Partial<Omit<RequestRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>): Promise<RequestRecord>;
  listRequestsByOwner(siteId: string, requesterSub: string): Promise<RequestRecord[]>;
  listOpenRequests(siteId: string, limit: number): Promise<RequestRecord[]>;
  listOpenRequestsAll(limit: number): Promise<RequestRecord[]>;
  /** Newest first, closed ones included: the staff website worklist. */
  listSiteRequests(siteId: string, limit: number): Promise<RequestRecord[]>;

  upsertStaff(s: StaffRecord): Promise<StaffRecord>;
  getStaff(providerId: string, staffId: string): Promise<StaffRecord | null>;
  listStaff(providerIds: readonly string[]): Promise<StaffRecord[]>;

  /** The one atomic step that prevents double assignment: checks every time-holding visit of the same staff member (travel buffers included) and the one-live-visit-per-sequence rule, then inserts. */
  claimVisit(v: VisitRecord, opts?: { replacing?: string }): Promise<ClaimResult>;
  getVisit(siteId: string, visitId: string): Promise<VisitRecord | null>;
  findVisitByAssignKey(siteId: string, assignKey: string): Promise<VisitRecord | null>;
  updateVisit(visitId: string, expectedVersion: number, patch: Partial<Omit<VisitRecord, 'visitId' | 'siteId' | 'requestId' | 'version' | 'createdAt'>>): Promise<VisitRecord>;
  listVisits(siteId: string, requestId: string): Promise<VisitRecord[]>;
  listHoldingVisitsOfStaff(staffId: string, from: string, to: string): Promise<VisitRecord[]>;
  listHoldingVisitsOfProviders(providerIds: readonly string[], from: string, to: string): Promise<VisitRecord[]>;

  /** Append once per eventKey. Returns false when it already exists (a replay). */
  appendEvent(e: EventRecord): Promise<boolean>;
  listEvents(siteId: string, requestId: string): Promise<EventRecord[]>;
}

/** Roles of a staff account at one site, read fresh on every call. Anything not proven is denied. */
export interface StaffAuthPort {
  rolesOf(sub: string, scope: SiteScope): Promise<{ roles: ReadonlySet<'DISPATCHER' | 'NURSE'>; staffId: string | null; branchIds: readonly string[] | null }>;
}

/** Facts about the site that only the registry knows. */
export interface SiteFacts { siteServes: boolean; canonicalHost: string | null; hostOrigin: 'INCLUDED' | 'CUSTOM'; slug: string; locale: string }
export interface NursingSiteDeps {
  backend: NursingSiteBackend; store: NursingSiteStore; staffAuth: StaffAuthPort;
  siteFacts(siteId: string): Promise<SiteFacts | null>;
  /** Direct commission is zero unless an explicit agreement says otherwise. */
  directAgreement(organizationId: string): Promise<{ version: string; contracted: boolean; percentBps: number }>;
  now(): Date; newId(prefix: string): string;
  /** Hours after which an unconfirmed request with nobody assigned expires. */
  requestExpiryHours: number;
}
