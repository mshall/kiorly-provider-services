import type { PractitionerGate } from '../provider-sites/provider-sites-public';
import type { JourneyState } from '../provider-sites/provider-sites-public';
import type { Window, PriorVisit, SlotRow } from './clinic-site-core';

/** What the server knows about the site (verified by the resolver, never from the client). */
export interface SiteScope { siteId: string; organizationId: string; branchId: string | null }
/** The Clinic tenants and clinics that belong to the site's organisation (or branch), from the identity mapping. Empty means the site has no Clinic behind it: every call is refused. */
export interface ClinicTarget { clinicIds: string[] }

export interface FeeEntry {
  typeId: string; nameEn: string | null; nameAr: string | null; amountMinor: number; currency: string; durationMinutes: number | null;
  depositRequired: boolean; depositMinor: number; /** Published by the clinic. Absent = no free follow-up (never invented). */ followUpWindowDays: number | null; insurers: string[];
}
export interface ProviderRow {
  providerId: string; clinicId: string; clinicianId: string; status: string; market: string;
  nameEn: string | null; nameAr: string | null; clinicNameEn: string | null; clinicNameAr: string | null; specialty: string | null; languages: string[];
  addressEn: string | null; addressAr: string | null; nextSlotAt: string | null; cancellationPolicy: string | null; fees: FeeEntry[]; /** Organisation that owns the listing, for per-organisation switches. Never shown. */ tenantId?: string | null;
}
/** A snapshot of the booking in the booking system (BookingIntent). The appointment itself lives in the Clinic. */
export interface BookingSnapshot {
  bookingId: string; sub: string; status: string; depositStatus: string; depositAmountMinor: number; currency: string; startsAt: string; endsAt: string;
  holdExpiresAt: string | null; providerId: string; clinicId: string; typeId: string; channel: string; version: number; appointmentId: string | null;
  cancellationReason: string | null; failureCode: string | null; disruption: { reason: string; options: string[] } | null;
}
export interface ReleasedDocument { id: string; kind: string; title: string | null; signedAt: string | null }
export interface DepositCheckout { reference: string; amountMinor: number; currency: string; expiresAt: string }

/**
 * The only way the adapter reaches the booking system. The production implementation wraps BookingService, CatalogService and PayService, so there is exactly one booking system:
 * the same holds, confirmations, cancellations, deposits and Clinic calendar writes the app uses. Tests replace it with a fake that shares one calendar with a reception channel.
 */
export interface ClinicSiteBackend {
  scope(site: SiteScope): Promise<ClinicTarget>;
  listProviders(t: ClinicTarget, q: { clinicId?: string; specialty?: string; search?: string }): Promise<ProviderRow[]>;
  /** null when the provider is not inside the target (cross-tenant and cross-branch isolation lives here and is asserted by tests). */
  getProvider(t: ClinicTarget, providerId: string): Promise<ProviderRow | null>;
  slots(p: ProviderRow, typeId: string, from: Date, to: Date, fresh: boolean): Promise<SlotRow[]>;
  absences(p: ProviderRow, from: Date, to: Date): Promise<Window[]>;
  /** Visits the verified patient completed in this clinic. Empty for guests. */
  priorVisits(sub: string, p: ProviderRow): Promise<PriorVisit[]>;
  /** Creates or refreshes the guest profile for a guest session (sub is derived by the caller, stable per site and session). No Passport account is created. */
  ensureGuest(i: { sub: string; contact: { name: string; phone: string }; locale: string }): Promise<void>;
  hold(i: { sub: string; p: ProviderRow; typeId: string; startsAt: string; endsAt: string; bookingPageSlug: string }): Promise<BookingSnapshot>;
  releaseHold(sub: string, bookingId: string): Promise<BookingSnapshot>;
  confirm(i: { sub: string; bookingId: string; consent: boolean }): Promise<BookingSnapshot>;
  cancel(i: { sub: string; bookingId: string; reason?: string }): Promise<BookingSnapshot>;
  reschedule(i: { sub: string; bookingId: string; startsAt: string; endsAt: string }): Promise<BookingSnapshot>;
  snapshot(bookingId: string): Promise<BookingSnapshot | null>;
  depositCheckout(i: { sub: string; bookingId: string }): Promise<DepositCheckout>;
  /** Idempotent: refunds a captured deposit of a booking that is no longer live. */
  refundDeposit(bookingId: string, reason: string): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'>;
  /** Documents the Clinic released to this patient for this visit (metadata only; content stays behind the patient's own authenticated vault). */
  releasedDocuments(sub: string, b: BookingSnapshot): Promise<ReleasedDocument[]>;
  /** Moves every booking of a guest to the verified Passport subject. Returns how many bookings moved. */
  claimGuest(guestSub: string, sub: string): Promise<number>;
}

export interface StoredQuote {
  quoteId: string; siteId: string; organizationId: string; branchId: string | null; actorKey: string;
  providerId: string; clinicId: string; clinicianId: string; typeId: string; startsAt: string; endsAt: string;
  totalMinor: number; feeMinor: number; depositMinor: number; depositRequired: boolean; currency: string; durationMinutes: number;
  followUpFree: boolean; followUpReason: string; validUntil: string; createdAt: string;
}
export interface SiteBookingRecord {
  requestId: string; siteId: string; organizationId: string; branchId: string | null; correlationId: string; requestKey: string; quoteId: string | null;
  bookingId: string; providerId: string; clinicId: string; clinicianId: string; typeId: string; startsAt: string; endsAt: string;
  ownerSub: string; ownerKind: 'GUEST' | 'PASSPORT'; guestSessionHash: string | null; contactPhoneHash: string | null;
  journey: JourneyState; channel: string; commercialSource: string; arrivalNoticedAt: string | null; transferOf: string | null; rebookOf: string | null;
  quotedDepositMinor: number; quotedDepositRequired: boolean; claimedAt: string | null; version: number; createdAt: string; updatedAt: string;
}
export class StoreConflict extends Error { constructor(readonly id: string) { super(`version conflict: ${id}`); } }
export interface ClinicSiteStore {
  saveQuote(q: StoredQuote): Promise<void>;
  getQuote(quoteId: string): Promise<StoredQuote | null>;
  /** Atomic on (siteId, requestKey): a replay returns the stored record with created=false. */
  createBooking(r: SiteBookingRecord): Promise<{ record: SiteBookingRecord; created: boolean }>;
  getBooking(siteId: string, requestId: string): Promise<SiteBookingRecord | null>;
  findByRequestKey(siteId: string, requestKey: string): Promise<SiteBookingRecord | null>;
  /** Optimistic: applies the patch only when `expectedVersion` is current, bumps the version, else throws StoreConflict. */
  updateBooking(requestId: string, expectedVersion: number, patch: Partial<Omit<SiteBookingRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>): Promise<SiteBookingRecord>;
  listByOwner(siteId: string, ownerSub: string): Promise<SiteBookingRecord[]>;
  listOpen(limit: number): Promise<SiteBookingRecord[]>;
  /** Newest first. For the staff worklist. */
  listBySite(siteId: string, limit: number): Promise<SiteBookingRecord[]>;
}

/** Facts about the site that only the registry knows. */
export interface SiteFacts { siteServes: boolean; canonicalHost: string | null; hostOrigin: 'INCLUDED' | 'CUSTOM'; slug: string; locale: string }
export interface ClinicSiteDeps {
  /** V6 B15: a practitioner is shown or bookable on a site only while their affiliation is approved. */
  practitioners: PractitionerGate;
  backend: ClinicSiteBackend; store: ClinicSiteStore;
  siteFacts(siteId: string): Promise<SiteFacts | null>;
  /** Direct commission is zero unless an explicit agreement says otherwise. */
  directAgreement(organizationId: string): Promise<{ version: string; contracted: boolean; percentBps: number }>;
  now(): Date; newId(prefix: string): string;
  /** Minutes before a visit after which a patient can no longer move it to another branch. */
  transferNoticeMinutes: number; leadMinutes: number;
}
