import { createHash } from 'node:crypto';
import { AdapterGateway, type CallContext } from '../provider-sites/provider-sites-public';
import { ProviderSiteBookingService, type BookingSiteStore } from '../provider-site-booking/provider-site-booking-public';
import type { Attribution } from '../provider-site-booking/provider-site-booking-public';
import { ClinicSiteAdapter } from './clinic-site.adapter';
import { ClinicSiteService } from './clinic-site.service';
import { isOpenJourney, phoneHash } from './clinic-site-core';
import type { Window, PriorVisit, SlotRow } from './clinic-site-core';
import { StoreConflict, type BookingSnapshot, type ClinicSiteBackend, type ClinicSiteDeps, type ClinicSiteStore, type ClinicTarget, type DepositCheckout, type ProviderRow, type ReleasedDocument, type SiteBookingRecord, type SiteFacts, type SiteScope, type StoredQuote } from './clinic-site.ports';

/** Synthetic fixtures only: fictional clinics, doctors and patients. No real data. */
export const SITE_A: SiteScope = { siteId: 'site-a', organizationId: 'org-a', branchId: null };
export const SITE_B: SiteScope = { siteId: 'site-b', organizationId: 'org-b', branchId: null };
export const SITE_A_BRANCH2: SiteScope = { siteId: 'site-a2', organizationId: 'org-a', branchId: 'branch-2' };

export const fee = (typeId: string, o: Partial<ProviderRow['fees'][number]> = {}): ProviderRow['fees'][number] => ({ typeId, nameEn: `Visit ${typeId}`, nameAr: null, amountMinor: 50_000, currency: 'EGP', durationMinutes: 30, depositRequired: false, depositMinor: 0, followUpWindowDays: null, insurers: [], ...o });
export const provider = (id: string, clinicId: string, o: Partial<ProviderRow> = {}): ProviderRow => ({
  providerId: id, clinicId, clinicianId: `c-${id}`, status: 'LIVE', market: 'EG', nameEn: `Dr ${id}`, nameAr: null, clinicNameEn: `Clinic ${clinicId}`, clinicNameAr: null, specialty: 'cardiology', languages: ['ar', 'en'],
  addressEn: 'Fictional street 1', addressAr: null, nextSlotAt: null, cancellationPolicy: 'Free until 24 hours before', fees: [fee('t1')], ...o,
});

export const T0 = new Date('2026-12-21T08:00:00Z');
export const at = (h: number, m = 0, day = 22): string => new Date(Date.UTC(2026, 11, day, h, m)).toISOString();
export const slot = (h: number, day = 22): SlotRow => ({ startsAt: at(h, 0, day), endsAt: at(h, 30, day) });

/**
 * A fake booking system with ONE calendar that two channels write to: the provider site (through the adapter) and reception (`receptionBook`). A clinician's time can be held once,
 * exactly like the Clinic lock. Holds expire, deposits are captured by `payDeposit`, the Clinic acts through `clinic*`.
 */
export class FakeBackend implements ClinicSiteBackend {
  providers: ProviderRow[] = [];
  /** siteId -> clinic ids */
  scopes = new Map<string, string[]>();
  slotsBy = new Map<string, SlotRow[]>();
  absencesBy = new Map<string, Window[]>();
  prior = new Map<string, PriorVisit[]>();
  docs = new Map<string, ReleasedDocument[]>();
  bookings = new Map<string, BookingSnapshot>();
  guests = new Map<string, { name: string; phone: string }>();
  calendar = new Map<string, string>(); // `${clinicianId}|${startsAt}` -> bookingId | 'RECEPTION'
  refunds: string[] = [];
  holdMinutes = 5; depositFor = new Map<string, number>(); seq = 0; now: () => Date = () => T0;
  holdFailure: Error | null = null;
  /** When true the slot list ignores the calendar (a cached list): the collision then happens at the hold, exactly like the 60 s slot cache against a reception booking. */
  staleSlots = false;
  slotRequests = 0;
  async scope(s: SiteScope): Promise<ClinicTarget> { return { clinicIds: this.scopes.get(s.siteId) ?? [] }; }
  async listProviders(t: ClinicTarget, q: { clinicId?: string; specialty?: string; search?: string }) {
    return this.providers.filter((p) => t.clinicIds.includes(p.clinicId) && (!q.clinicId || p.clinicId === q.clinicId) && (!q.specialty || p.specialty === q.specialty) && (!q.search || `${p.nameEn} ${p.specialty}`.toLowerCase().includes(q.search.toLowerCase())));
  }
  async getProvider(t: ClinicTarget, id: string) { return this.providers.find((p) => p.providerId === id && t.clinicIds.includes(p.clinicId)) ?? null; }
  private key = (p: ProviderRow, typeId: string) => `${p.providerId}|${typeId}`;
  async slots(p: ProviderRow, typeId: string, from: Date, to: Date): Promise<SlotRow[]> {
    this.slotRequests++;
    return (this.slotsBy.get(this.key(p, typeId)) ?? []).filter((s) => Date.parse(s.startsAt) >= from.getTime() && Date.parse(s.startsAt) < to.getTime() && (this.staleSlots || !this.calendar.has(`${p.clinicianId}|${s.startsAt}`)));
  }
  async absences(p: ProviderRow): Promise<Window[]> { return this.absencesBy.get(p.providerId) ?? []; }
  async priorVisits(sub: string): Promise<PriorVisit[]> { return this.prior.get(sub) ?? []; }
  async ensureGuest(i: { sub: string; contact: { name: string; phone: string } }) { this.guests.set(i.sub, i.contact); }
  receptionBook(p: ProviderRow, startsAt: string) { const k = `${p.clinicianId}|${startsAt}`; if (this.calendar.has(k)) throw new Error('RECEPTION_SLOT_TAKEN'); this.calendar.set(k, 'RECEPTION'); }
  async hold(i: { sub: string; p: ProviderRow; typeId: string; startsAt: string; endsAt: string; bookingPageSlug: string }): Promise<BookingSnapshot> {
    if (this.holdFailure) throw this.holdFailure;
    const k = `${i.p.clinicianId}|${i.startsAt}`;
    if (this.calendar.has(k)) { const e: Error & { code?: string } = new Error('Slot taken'); e.code = 'SLOT_TAKEN'; throw e; }
    const id = `kx_bk_${++this.seq}`; this.calendar.set(k, id);
    const dep = this.depositFor.get(i.p.providerId) ?? 0;
    const b: BookingSnapshot = { bookingId: id, sub: i.sub, status: 'HELD', depositStatus: dep > 0 ? 'REQUIRED' : 'NONE', depositAmountMinor: dep, currency: 'EGP', startsAt: i.startsAt, endsAt: i.endsAt, holdExpiresAt: new Date(this.now().getTime() + this.holdMinutes * 60_000).toISOString(), providerId: i.p.providerId, clinicId: i.p.clinicId, typeId: i.typeId, channel: 'CLINIC_LINK', version: 1, appointmentId: null, cancellationReason: null, failureCode: null, disruption: null };
    this.bookings.set(id, b); return { ...b };
  }
  private mut(id: string, patch: Partial<BookingSnapshot>): BookingSnapshot { const b = this.bookings.get(id)!; const n = { ...b, ...patch, version: b.version + 1 }; this.bookings.set(id, n); return { ...n }; }
  private freeSlot(b: BookingSnapshot) { const p = this.providers.find((x) => x.providerId === b.providerId)!; this.calendar.delete(`${p.clinicianId}|${b.startsAt}`); }
  async releaseHold(sub: string, id: string) { const b = this.bookings.get(id)!; if (b.status === 'HELD') { this.freeSlot(b); return this.mut(id, { status: 'EXPIRED', failureCode: 'RELEASED_BY_PATIENT' }); } return { ...b }; }
  async confirm(i: { sub: string; bookingId: string }) {
    const b = this.bookings.get(i.bookingId)!; if (b.sub !== i.sub) throw new Error('not owner');
    if (b.status !== 'HELD') return { ...b };
    if (b.holdExpiresAt && Date.parse(b.holdExpiresAt) <= this.now().getTime()) { this.freeSlot(b); this.mut(i.bookingId, { status: 'EXPIRED', failureCode: 'HOLD_EXPIRED' }); const e: Error & { code?: string } = new Error('Hold expired'); e.code = 'HOLD_EXPIRED'; throw e; }
    return this.mut(i.bookingId, { status: 'PENDING_CLINIC', holdExpiresAt: null, appointmentId: `apt-${i.bookingId}` });
  }
  clinicConfirm(id: string) { return this.mut(id, { status: 'CONFIRMED' }); }
  clinicCheckIn(id: string) { return this.mut(id, { status: 'CHECKED_IN' }); }
  clinicComplete(id: string, docs: ReleasedDocument[] = []) { this.docs.set(id, docs); return this.mut(id, { status: 'COMPLETED' }); }
  clinicNoShow(id: string) { return this.mut(id, { status: 'NO_SHOW' }); }
  expire(id: string) { const b = this.bookings.get(id)!; this.freeSlot(b); return this.mut(id, { status: 'EXPIRED', failureCode: 'HOLD_EXPIRED' }); }
  /** A deposit captured by the payment provider. A dead booking makes the platform refund it (BookingService.onDepositCaptured). */
  payDeposit(id: string) { const b = this.bookings.get(id)!; if (['CANCELLED', 'EXPIRED', 'INTENT'].includes(b.status)) { this.refunds.push(id); return this.mut(id, { depositStatus: 'REFUNDED' }); } return this.mut(id, { depositStatus: 'PAID' }); }
  async cancel(i: { sub: string; bookingId: string; reason?: string }) {
    const b = this.bookings.get(i.bookingId)!; if (b.sub !== i.sub) throw new Error('not owner');
    if (b.status === 'HELD') return this.releaseHold(i.sub, i.bookingId);
    if (!['PENDING_CLINIC', 'CONFIRMED'].includes(b.status)) { const e: Error & { code?: string } = new Error('not changeable'); e.code = 'BOOKING_NOT_CHANGEABLE'; throw e; }
    this.freeSlot(b);
    if (b.depositStatus === 'PAID') this.refunds.push(b.bookingId);
    return this.mut(i.bookingId, { status: 'CANCELLED', cancellationReason: i.reason ?? null, depositStatus: b.depositStatus === 'PAID' ? 'REFUNDED' : 'NONE' === b.depositStatus ? 'NONE' : b.depositStatus });
  }
  async reschedule(i: { sub: string; bookingId: string; startsAt: string; endsAt: string }) {
    const b = this.bookings.get(i.bookingId)!; if (b.sub !== i.sub) throw new Error('not owner');
    const p = this.providers.find((x) => x.providerId === b.providerId)!; const k = `${p.clinicianId}|${i.startsAt}`;
    if (this.calendar.has(k)) { const e: Error & { code?: string } = new Error('Slot taken'); e.code = 'SLOT_TAKEN'; throw e; }
    this.freeSlot(b); this.calendar.set(k, b.bookingId);
    return this.mut(i.bookingId, { startsAt: i.startsAt, endsAt: i.endsAt });
  }
  async snapshot(id: string) { const b = this.bookings.get(id); return b ? { ...b } : null; }
  async depositCheckout(i: { sub: string; bookingId: string }): Promise<DepositCheckout> { const b = this.bookings.get(i.bookingId)!; return { reference: `pay-${b.bookingId}`, amountMinor: b.depositAmountMinor, currency: b.currency, expiresAt: new Date(this.now().getTime() + 30 * 60_000).toISOString() }; }
  async refundDeposit(id: string): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'> { const b = this.bookings.get(id)!; if (b.depositStatus !== 'PAID') return 'NOTHING_TO_REFUND'; this.refunds.push(id); this.mut(id, { depositStatus: 'REFUNDED' }); return 'REFUNDED'; }
  async releasedDocuments(sub: string, b: BookingSnapshot) { return b.sub === sub ? this.docs.get(b.bookingId) ?? [] : []; }
  async claimGuest(guestSub: string, sub: string) { let n = 0; for (const [id, b] of this.bookings) if (b.sub === guestSub) { this.bookings.set(id, { ...b, sub }); n++; } return n; }
}

export class MemoryStore implements ClinicSiteStore {
  quotes = new Map<string, StoredQuote>(); recs = new Map<string, SiteBookingRecord>();
  async saveQuote(q: StoredQuote) { this.quotes.set(q.quoteId, q); }
  async getQuote(id: string) { return this.quotes.get(id) ?? null; }
  async createBooking(r: SiteBookingRecord) { const ex = [...this.recs.values()].find((x) => x.siteId === r.siteId && x.requestKey === r.requestKey); if (ex) return { record: ex, created: false }; this.recs.set(r.requestId, r); return { record: r, created: true }; }
  async getBooking(siteId: string, id: string) { const r = this.recs.get(id); return r && r.siteId === siteId ? r : null; }
  async findByRequestKey(siteId: string, key: string) { return [...this.recs.values()].find((x) => x.siteId === siteId && x.requestKey === key) ?? null; }
  async updateBooking(id: string, v: number, patch: Partial<SiteBookingRecord>) { const r = this.recs.get(id); if (!r || r.version !== v) throw new StoreConflict(id); const n = { ...r, ...patch, version: r.version + 1, updatedAt: new Date().toISOString() }; this.recs.set(id, n); return n; }
  async listByOwner(siteId: string, ownerSub: string) { return [...this.recs.values()].filter((r) => r.siteId === siteId && r.ownerSub === ownerSub); }
  async listBySite(siteId: string, limit: number) { return [...this.recs.values()].filter((r) => r.siteId === siteId).reverse().slice(0, limit); }
  async listOpen(limit: number) { return [...this.recs.values()].filter((r) => isOpenJourney(r.journey)).slice(0, limit); }
}

/** Minimal in-memory V5-F store (same guarantees: one live claim per slot key, attribution written once). */
export class MemoryBookingSite implements BookingSiteStore {
  private slots = new Map<string, { bookingId: string; channel: string }>(); private byBooking = new Map<string, string>(); private attrs = new Map<string, Attribution>();
  async claimSlot(k: string, bookingId: string, channel: string) { const c = this.slots.get(k); if (c) return { ok: c.bookingId === bookingId, replay: c.bookingId === bookingId, winnerBookingId: c.bookingId }; this.slots.set(k, { bookingId, channel }); this.byBooking.set(bookingId, k); return { ok: true, replay: false, winnerBookingId: bookingId }; }
  async releaseSlot(bookingId: string) { const k = this.byBooking.get(bookingId); if (k) { this.slots.delete(k); this.byBooking.delete(bookingId); } }
  async saveAttribution(bookingId: string, a: Attribution) { const c = this.attrs.get(bookingId); if (c) return { stored: c, created: false }; this.attrs.set(bookingId, a); return { stored: a, created: true }; }
  async getAttribution(id: string) { return this.attrs.get(id) ?? null; }
  async saveHandoff() { /* not needed by these fixtures */ } async getHandoff() { return null; } async consumeHandoff() { return false; }
  claimedKeys() { return [...this.slots.keys()]; }
}

export function build(o: { facts?: Partial<SiteFacts> | null } = {}) {
  const backend = new FakeBackend(); const store = new MemoryStore(); const bs = new MemoryBookingSite();
  let n = 0; let clock = T0;
  const facts: { v: SiteFacts | null } = { v: o.facts === null ? null : { siteServes: true, canonicalHost: 'dr-a.test.kiorly.example', hostOrigin: 'INCLUDED', slug: 'dr-a', locale: 'ar', ...(o.facts ?? {}) } };
  // every practitioner is approved unless a test withdraws one (`unapproved` holds offering refs)
  const unapproved = new Set<string>();
  const practitioners = { approved: async (_s: unknown, refs: readonly string[]) => new Set(refs.filter((r) => !unapproved.has(r))) };
  const deps: ClinicSiteDeps = {
    backend, store, practitioners, siteFacts: async () => facts.v, directAgreement: async () => ({ version: 'DIRECT_ZERO_V1', contracted: false, percentBps: 0 }),
    now: () => clock, newId: (p) => `${p}_${++n}`, transferNoticeMinutes: 120, leadMinutes: 30,
  };
  backend.now = () => clock;
  const siteBooking = new ProviderSiteBookingService(bs, 'https://app.test.kiorly.example', () => clock);
  const svc = new ClinicSiteService(deps, siteBooking); const adapter = new ClinicSiteAdapter(svc);
  const gateway = new AdapterGateway(undefined, () => `corr_${++n}`); gateway.register(adapter);
  backend.scopes.set(SITE_A.siteId, ['clinic-1', 'clinic-2']); backend.scopes.set(SITE_A_BRANCH2.siteId, ['clinic-2']); backend.scopes.set(SITE_B.siteId, ['clinic-9']);
  const p1 = provider('p1', 'clinic-1'); const p2 = provider('p2', 'clinic-2', { specialty: 'cardiology' }); const pb = provider('pb', 'clinic-9', { specialty: 'cardiology' });
  backend.providers = [p1, p2, pb];
  const call = <T>(scope: SiteScope, op: Parameters<AdapterGateway['call']>[1], actor: CallContext['actor'], input: unknown, idem?: string, corr?: string) =>
    gateway.call<T>({ siteId: scope.siteId, organizationId: scope.organizationId, branchId: scope.branchId, product: 'CLINIC', source: 'DIRECT' }, op, { locale: 'ar', actor, ...(idem ? { idempotencyKey: idem } : {}), ...(corr ? { correlationId: corr } : {}) }, input);
  return { backend, unapproved, store, bs, svc, adapter, gateway, deps, siteBooking, p1, p2, pb, call, facts, setNow: (d: Date) => { clock = d; }, phoneHash };
}
export const guest = (id = 'sess-1'): CallContext['actor'] => ({ kind: 'GUEST', subjectId: id });
export const passport = (sub = 'u-1'): CallContext['actor'] => ({ kind: 'PASSPORT', subjectId: sub });
export const hashOf = (s: string) => createHash('sha256').update(s).digest('hex');
