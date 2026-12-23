import type { JourneyState } from '../provider-sites/provider-sites-public';
import type { CollectionType, HomeAddress, HomeCoverage, LabTestRow, ReleasedReport, SlotRow } from './lab-site-core';

/** What the server knows about the site (verified by the resolver, never from the client). */
export interface SiteScope { siteId: string; organizationId: string; branchId: string | null }
/**
 * The lab connection and branches that belong to the site's organisation (or branch). `labIds` empty means the site has no lab behind it: every call is refused.
 * `registrationId` is the Lab partner registration that owns those branches (null = the environment default connection).
 */
export interface LabTarget { registrationId: string | null; labIds: string[]; labNames: Record<string, { en: string | null; ar: string | null }> }

export interface BookingAvailability { active: boolean; reason: 'LAB_NOT_CONNECTED' | 'BOOKINGS_SWITCHED_OFF' | 'PARTNER_PAUSED' | null }
export interface LabQuoteFromLab { tests: Array<{ code: string; name: string; nameAr?: string; priceMinor: number }>; collectionFeeMinor: number; currency: string }

/** A booking in the existing lab booking system (LabBooking + its Kiorly Pay intent). The order itself lives in the Lab. */
export interface LabBookingSnapshot {
  bookingId: string; sub: string; labId: string; status: string; collectionType: CollectionType; slotStartsAt: string; slotEndsAt: string;
  tests: Array<{ code: string; name: string; priceMinor: number }>; subtotalMinor: number; collectionFeeMinor: number; totalMinor: number; currency: string;
  payment: { paymentId: string | null; status: string | null; checkoutUrl: string | null };
  rejectionReason: string | null; labOrderId: string | null; partnerOrderId: string | null; origin: string;
}
/** The original a patient shared. Kept as the patient's own vault record: the site stores a reference and the digest, never a copy that could drift. */
export interface OriginalDoc { recordId: string; kind: 'UPLOAD' | 'LAB_ORDER'; sha256: string | null; mimeType: string | null; sizeBytes: number | null; fileName: string | null; title: string | null }
export interface ImportSource { original: OriginalDoc; /** Lines the source itself lists (an electronic order); a plain upload has none. */ tests: Array<{ code: string | null; name: string | null }>; labOrderId: string | null; /** The referring clinic when a Clinic issued the order. */ referrerClinicId: string | null; orderStatus: string | null }
export interface DocumentIn { fileName: string; mimeType: string; contentBase64: string; title?: string }

/**
 * The only way the adapter reaches the lab system. The production implementation wraps LabClient, LabService, RecordsService and the platform flags, so there is exactly one lab order,
 * payment and result path. Tests replace it with a fake that shares one lab between the site channel and the lab's own staff.
 */
export interface LabSiteBackend {
  scope(site: SiteScope): Promise<LabTarget>;
  availability(t: LabTarget): Promise<BookingAvailability>;
  /** Tests offered by the branches INSIDE the target only (cross-tenant and cross-branch isolation lives here and is asserted by tests). */
  tests(t: LabTarget, q: { labId?: string }): Promise<LabTestRow[]>;
  /** The lab's authoritative price list for these tests (and the collection fee). */
  quote(t: LabTarget, i: { labId: string; codes: string[]; collectionType: CollectionType }): Promise<LabQuoteFromLab>;
  slots(t: LabTarget, i: { labId: string; collectionType: CollectionType; from: Date; to: Date; codes: string[] }): Promise<SlotRow[]>;
  homeCoverage(t: LabTarget, labId: string): Promise<HomeCoverage | null>;
  ensureGuest(i: { sub: string; contact: { name: string; phone: string }; locale: string }): Promise<void>;
  storeOriginal(sub: string, doc: DocumentIn): Promise<OriginalDoc>;
  /** null when the record is not the patient's own (no existence oracle). */
  importable(sub: string, recordId: string): Promise<ImportSource | null>;
  book(i: { sub: string; t: LabTarget; labId: string; codes: string[]; collectionType: CollectionType; slot: SlotRow; address?: HomeAddress; labOrderId?: string | null; contactPhone?: string | null }): Promise<LabBookingSnapshot>;
  cancel(sub: string, bookingId: string): Promise<LabBookingSnapshot>;
  snapshot(bookingId: string): Promise<LabBookingSnapshot | null>;
  /** Reports in the patient's vault for this booking (all versions with their verification state). */
  reports(sub: string, b: LabBookingSnapshot): Promise<ReleasedReport[]>;
  /** Whether the order came from a referring clinic, so the released result also goes back to that clinician. */
  referrer(b: LabBookingSnapshot): Promise<{ applies: boolean; clinicId: string | null }>;
  claimGuest(guestSub: string, sub: string): Promise<number>;
}

export interface StoredQuote {
  quoteId: string; siteId: string; organizationId: string; branchId: string | null; actorKey: string; labId: string; codes: string[]; collectionType: CollectionType;
  slotStartsAt: string; slotEndsAt: string; addressHash: string | null; serviceRequestId: string | null; reviewedBy: 'STAFF' | 'LAB_PRICE_LIST';
  lines: Array<{ code: string; name: string; nameAr: string | null; priceMinor: number }>; subtotalMinor: number; collectionFeeMinor: number; totalMinor: number; currency: string; validUntil: string; createdAt: string;
}

export type RequestState = 'RECEIVED' | 'NEEDS_STAFF' | 'APPROVED' | 'DECLINED' | 'REVOKED' | 'EXPIRED' | 'ORDERED';
export interface RequestLine {
  lineId: string; text: string | null; code: string | null;
  status: 'MAPPED' | 'NEEDS_STAFF' | 'STAFF_MAPPED' | 'STAFF_DECLINED'; mappedCode: string | null; basis: string | null; reason: string | null; candidates: string[]; decidedBy: string | null; decidedAt: string | null;
}
/** A service request (a doctor's request for tests) shared by the patient. `original` and `source` never change after creation. */
export interface ServiceRequestRecord {
  requestId: string; siteId: string; organizationId: string; branchId: string | null; labId: string; correlationId: string; requestKey: string;
  ownerSub: string; ownerKind: 'GUEST' | 'PASSPORT'; guestSessionHash: string | null;
  source: { channel: 'UPLOAD' | 'PASSPORT_IMPORT'; sourceRef: string; importedAt: string }; original: OriginalDoc; labOrderId: string | null; referrerClinicId: string | null;
  lines: RequestLine[]; withheldCount: number; state: RequestState; reviewedBy: string | null; reviewedAt: string | null; revokedAt: string | null; expiresAt: string; version: number; createdAt: string; updatedAt: string;
}
export interface LabSiteOrderRecord {
  orderId: string; siteId: string; organizationId: string; branchId: string | null; correlationId: string; requestKey: string; quoteId: string; bookingId: string; labId: string; serviceRequestId: string | null; rebookOf: string | null;
  ownerSub: string; ownerKind: 'GUEST' | 'PASSPORT'; guestSessionHash: string | null; contactPhoneHash: string | null; journey: JourneyState; commercialSource: string;
  labStatus: string | null; specimen: { rejections: number; recollectionPending: boolean; lastReason: string | null }; hadRelease: boolean; seenEvents: string[];
  claimedAt: string | null; version: number; createdAt: string; updatedAt: string;
}
export class LabStoreConflict extends Error { constructor(readonly id: string) { super(`version conflict: ${id}`); } }
export interface LabSiteStore {
  saveQuote(q: StoredQuote): Promise<void>;
  getQuote(quoteId: string): Promise<StoredQuote | null>;
  /** Atomic on (siteId, requestKey). */
  createRequest(r: ServiceRequestRecord): Promise<{ record: ServiceRequestRecord; created: boolean }>;
  getRequest(siteId: string, requestId: string): Promise<ServiceRequestRecord | null>;
  getRequestById(requestId: string): Promise<ServiceRequestRecord | null>;
  findRequestByKey(siteId: string, requestKey: string): Promise<ServiceRequestRecord | null>;
  /** Optimistic. `original` and `source` can never be patched. */
  updateRequest(requestId: string, expectedVersion: number, patch: Partial<Pick<ServiceRequestRecord, 'lines' | 'state' | 'reviewedBy' | 'reviewedAt' | 'revokedAt'>>): Promise<ServiceRequestRecord>;
  listRequestsByState(siteId: string, states: RequestState[], limit: number): Promise<ServiceRequestRecord[]>;
  /** Atomic on (siteId, requestKey) and on the open order of one service request (one order per authorised request). */
  createOrder(r: LabSiteOrderRecord): Promise<{ record: LabSiteOrderRecord; created: boolean; conflict?: 'REQUEST_ALREADY_ORDERED' }>;
  getOrder(siteId: string, orderId: string): Promise<LabSiteOrderRecord | null>;
  findOrderByKey(siteId: string, requestKey: string): Promise<LabSiteOrderRecord | null>;
  findOrderByBooking(bookingId: string): Promise<LabSiteOrderRecord | null>;
  findOrderByQuote(quoteId: string): Promise<LabSiteOrderRecord | null>;
  updateOrder(orderId: string, expectedVersion: number, patch: Partial<Omit<LabSiteOrderRecord, 'orderId' | 'siteId' | 'version' | 'createdAt'>>): Promise<LabSiteOrderRecord>;
  listOrdersByOwner(siteId: string, ownerSub: string): Promise<LabSiteOrderRecord[]>;
  listOpenOrders(limit: number): Promise<LabSiteOrderRecord[]>;
  /** Newest first. For the staff worklist. */
  listOrdersBySite(siteId: string, limit: number): Promise<LabSiteOrderRecord[]>;
}

export interface SiteFacts { siteServes: boolean; canonicalHost: string | null; hostOrigin: 'INCLUDED' | 'CUSTOM'; slug: string; locale: string }
export interface LabSiteDeps {
  backend: LabSiteBackend; store: LabSiteStore;
  siteFacts(siteId: string): Promise<SiteFacts | null>;
  now(): Date; newId(prefix: string): string;
  leadMinutes: number;
  /** Single-use, audience-bound link into the trusted patient portal (ProviderSiteBookingService.issueHandoff in production). */
  issueHandoff(i: { siteId: string; intent: 'PORTAL' | 'SIGN_IN'; returnPath: string; facts: { siteServes: boolean; canonicalHost: string | null; callerSub: string | null } }): Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; code: string }>;
}
