import { createHash } from 'node:crypto';
import { AdapterGateway, type CallContext } from '../provider-sites/provider-sites-public';
import { LabSiteAdapter } from './lab-site.adapter';
import { LabSiteService } from './lab-site.service';
import { isOpenJourney, type CollectionType, type HomeAddress, type HomeCoverage, type LabTestRow, type ReleasedReport, type SlotRow } from './lab-site-core';
import {
  LabStoreConflict, type BookingAvailability, type DocumentIn, type ImportSource, type LabBookingSnapshot, type LabQuoteFromLab, type LabSiteBackend, type LabSiteDeps, type LabSiteOrderRecord, type LabSiteStore, type LabTarget,
  type OriginalDoc, type RequestState, type ServiceRequestRecord, type SiteScope, type StoredQuote,
} from './lab-site.ports';

/** Synthetic fixtures only: fictional laboratories and patients. No real data. */
export const SITE_A: SiteScope = { siteId: 'site-a', organizationId: 'org-a', branchId: null };
export const SITE_B: SiteScope = { siteId: 'site-b', organizationId: 'org-b', branchId: null };
export const SITE_A_BRANCH2: SiteScope = { siteId: 'site-a2', organizationId: 'org-a', branchId: 'branch-2' };
export const T0 = new Date('2026-12-21T08:00:00Z');
export const at = (h: number, m = 0, day = 22): string => new Date(Date.UTC(2026, 11, day, h, m)).toISOString();
export const slot = (h: number, day = 22): SlotRow => ({ startsAt: at(h, 0, day), endsAt: at(h + 1, 0, day) });

export const test = (labId: string, code: string, o: Partial<LabTestRow> = {}): LabTestRow => ({
  labId, code, name: code, nameAr: null, priceMinor: 10_000, currency: 'EGP', sampleType: 'Blood', homeCollection: true, preparation: null, preparationAr: null, turnaroundHours: 24, ...o,
});
export const CATALOG = (labId: string): LabTestRow[] => [
  test(labId, 'CBC', { name: 'Complete Blood Count', nameAr: 'صورة دم كاملة', priceMinor: 15_000, turnaroundHours: 6 }),
  test(labId, 'FBS', { name: 'Fasting Blood Sugar', nameAr: 'سكر صائم', priceMinor: 8_000, preparation: 'Fast for 8 to 10 hours; water is allowed', preparationAr: 'صيام من 8 إلى 10 ساعات' }),
  test(labId, 'HBA1C', { name: 'HbA1c', nameAr: 'السكر التراكمي', priceMinor: 20_000, turnaroundHours: 12 }),
  test(labId, 'CREAT', { name: 'Creatinine', nameAr: 'كرياتينين', priceMinor: 9_000 }),
  test(labId, 'ALT', { name: 'ALT', nameAr: 'إنزيم الكبد', priceMinor: 9_500 }),
  test(labId, 'TSH', { name: 'TSH', nameAr: 'هرمون الغدة الدرقية', priceMinor: 18_000, homeCollection: false }),
];

/** A fake lab system. One lab shared between the site channel and the lab's own staff (`lab*` methods), with its own price list, slots and specimen workflow. */
export class FakeLab implements LabSiteBackend {
  scopes = new Map<string, LabTarget>();
  catalog = new Map<string, LabTestRow[]>();
  slotsBy = new Map<string, SlotRow[]>(); // `${labId}|${type}`
  coverage = new Map<string, HomeCoverage | null>();
  collectionFee = 5_000;
  bookingsOn = true;
  bookings = new Map<string, LabBookingSnapshot>();
  guests = new Map<string, { name: string; phone: string }>();
  records = new Map<string, { sub: string; kind: 'UPLOAD' | 'LAB_ORDER'; tests: Array<{ code: string | null; name: string | null }>; issuerClinic: string | null; status: string }>();
  reportsBy = new Map<string, ReleasedReport[]>(); // bookingId
  orders: string[] = []; // lab orders created (one per booking)
  refunds: string[] = [];
  seq = 0; bookCalls = 0; failNextBook: Error | null = null;
  async scope(s: SiteScope): Promise<LabTarget> { return this.scopes.get(s.siteId) ?? { registrationId: null, labIds: [], labNames: {} }; }
  async availability(): Promise<BookingAvailability> { return this.bookingsOn ? { active: true, reason: null } : { active: false, reason: 'BOOKINGS_SWITCHED_OFF' }; }
  async tests(t: LabTarget, q: { labId?: string }) { return t.labIds.filter((l) => !q.labId || l === q.labId).flatMap((l) => this.catalog.get(l) ?? []); }
  async quote(t: LabTarget, i: { labId: string; codes: string[]; collectionType: CollectionType }): Promise<LabQuoteFromLab> {
    if (!t.labIds.includes(i.labId)) throw new Error('OUT_OF_SCOPE');
    const rows = this.catalog.get(i.labId) ?? [];
    return { tests: i.codes.flatMap((c) => { const r = rows.find((x) => x.code === c); return r ? [{ code: r.code, name: r.name, ...(r.nameAr ? { nameAr: r.nameAr } : {}), priceMinor: r.priceMinor }] : []; }), collectionFeeMinor: i.collectionType === 'HOME' ? this.collectionFee : 0, currency: 'EGP' };
  }
  async slots(t: LabTarget, i: { labId: string; collectionType: CollectionType; from: Date; to: Date }): Promise<SlotRow[]> {
    if (!t.labIds.includes(i.labId)) return [];
    const taken = new Set([...this.bookings.values()].filter((b) => !['CANCELLED', 'REJECTED'].includes(b.status) && b.labId === i.labId).map((b) => b.slotStartsAt));
    return (this.slotsBy.get(`${i.labId}|${i.collectionType}`) ?? []).filter((s) => Date.parse(s.startsAt) >= i.from.getTime() && Date.parse(s.startsAt) < i.to.getTime() && !taken.has(s.startsAt));
  }
  async homeCoverage(_t: LabTarget, labId: string) { return this.coverage.get(labId) ?? null; }
  async ensureGuest(i: { sub: string; contact: { name: string; phone: string } }) { this.guests.set(i.sub, i.contact); }
  async storeOriginal(sub: string, d: DocumentIn): Promise<OriginalDoc> {
    const id = `rec_${++this.seq}`; this.records.set(id, { sub, kind: 'UPLOAD', tests: [], issuerClinic: null, status: 'ISSUED' });
    return { recordId: id, kind: 'UPLOAD', sha256: createHash('sha256').update(d.contentBase64).digest('hex'), mimeType: d.mimeType, sizeBytes: d.contentBase64.length, fileName: d.fileName, title: d.title ?? d.fileName };
  }
  async importable(sub: string, recordId: string): Promise<ImportSource | null> {
    const r = this.records.get(recordId); if (!r || r.sub !== sub) return null;
    return { original: { recordId, kind: r.kind, sha256: `sha-${recordId}`, mimeType: 'application/pdf', sizeBytes: 1000, fileName: 'order.pdf', title: 'Lab order' }, tests: r.tests, labOrderId: r.kind === 'LAB_ORDER' ? `lo_${recordId}` : null, referrerClinicId: r.issuerClinic, orderStatus: r.kind === 'LAB_ORDER' ? r.status : null };
  }
  async book(i: { sub: string; t: LabTarget; labId: string; codes: string[]; collectionType: CollectionType; slot: SlotRow; address?: HomeAddress; labOrderId?: string | null }): Promise<LabBookingSnapshot> {
    this.bookCalls++;
    if (this.failNextBook) { const e = this.failNextBook; this.failNextBook = null; throw e; }
    if (!i.t.labIds.includes(i.labId)) throw new Error('OUT_OF_SCOPE');
    const clash = [...this.bookings.values()].some((b) => !['CANCELLED', 'REJECTED'].includes(b.status) && b.labId === i.labId && b.slotStartsAt === i.slot.startsAt);
    if (clash) throw Object.assign(new Error('That collection slot is no longer available'), { code: 'SLOT_TAKEN' });
    const q = await this.quote(i.t, { labId: i.labId, codes: i.codes, collectionType: i.collectionType });
    const sub = q.tests.reduce((s, x) => s + x.priceMinor, 0);
    const id = `kx_lb_${++this.seq}`;
    const snap: LabBookingSnapshot = { bookingId: id, sub: i.sub, labId: i.labId, status: 'PENDING_PAYMENT', collectionType: i.collectionType, slotStartsAt: i.slot.startsAt, slotEndsAt: i.slot.endsAt, tests: q.tests.map((x) => ({ code: x.code, name: x.name, priceMinor: x.priceMinor })), subtotalMinor: sub, collectionFeeMinor: q.collectionFeeMinor, totalMinor: sub + q.collectionFeeMinor, currency: 'EGP', payment: { paymentId: `pay_${this.seq}`, status: 'CREATED', checkoutUrl: 'https://pay.test.invalid/x' }, rejectionReason: null, labOrderId: i.labOrderId ?? null, partnerOrderId: null, origin: 'STOREFRONT' };
    this.bookings.set(id, snap); return snap;
  }
  async cancel(_sub: string, bookingId: string): Promise<LabBookingSnapshot> {
    const b = this.bookings.get(bookingId)!;
    if (['COLLECTED', 'RESULT_RELEASED'].includes(b.status)) throw Object.assign(new Error('The lab already collected or started processing this order'), { code: 'LAB_BOOKING_NOT_CANCELLABLE' });
    if (['CANCELLED', 'REJECTED'].includes(b.status)) return b;
    const paid = b.payment.status === 'CAPTURED';
    b.status = 'CANCELLED'; b.payment = { ...b.payment, status: paid ? 'REFUNDED' : 'FAILED' }; if (paid) this.refunds.push(bookingId);
    return { ...b };
  }
  async snapshot(id: string) { const b = this.bookings.get(id); return b ? { ...b, payment: { ...b.payment } } : null; }
  async reports(_sub: string, b: LabBookingSnapshot) { return this.reportsBy.get(b.bookingId) ?? []; }
  async referrer(b: LabBookingSnapshot) { const hit = [...this.records.entries()].find(([id, r]) => `lo_${id}` === b.labOrderId && r.issuerClinic); return hit ? { applies: true, clinicId: hit[1].issuerClinic } : { applies: false, clinicId: null }; }
  async claimGuest(from: string, to: string) { let n = 0; for (const b of this.bookings.values()) if (b.sub === from) { b.sub = to; n++; } return n; }
  // ── the lab's own staff and systems ──
  labPay(id: string) { const b = this.bookings.get(id)!; if (b.status === 'PENDING_PAYMENT') { b.status = 'SUBMITTED'; b.payment = { ...b.payment, status: 'CAPTURED' }; b.partnerOrderId = `lab-ord-${id}`; this.orders.push(b.partnerOrderId); } }
  labCollect(id: string) { this.bookings.get(id)!.status = 'COLLECTED'; }
  labRelease(id: string, version = 1, o: Partial<ReleasedReport> = {}) { const b = this.bookings.get(id)!; b.status = 'RESULT_RELEASED'; const list = (this.reportsBy.get(id) ?? []).filter((r) => r.version !== version); this.reportsBy.set(id, [...list, { recordId: `rep_${id}_${version}`, reportId: `r${version}`, version, verifyStatus: 'VERIFIED', active: true, signedAt: at(12), ...o }]); }
  labWithdraw(id: string, version: number) { this.reportsBy.set(id, (this.reportsBy.get(id) ?? []).map((r) => (r.version === version ? { ...r, verifyStatus: 'WITHDRAWN' } : r))); }
  addRecord(sub: string, kind: 'UPLOAD' | 'LAB_ORDER', tests: Array<{ code: string | null; name: string | null }> = [], issuerClinic: string | null = null): string { const id = `rec_${++this.seq}`; this.records.set(id, { sub, kind, tests, issuerClinic, status: 'ISSUED' }); return id; }
}

export class MemoryLabStore implements LabSiteStore {
  quotes = new Map<string, StoredQuote>(); requests = new Map<string, ServiceRequestRecord>(); orders = new Map<string, LabSiteOrderRecord>();
  async saveQuote(q: StoredQuote) { this.quotes.set(q.quoteId, q); }
  async getQuote(id: string) { return this.quotes.get(id) ?? null; }
  async createRequest(r: ServiceRequestRecord) { const ex = [...this.requests.values()].find((x) => x.siteId === r.siteId && x.requestKey === r.requestKey); if (ex) return { record: ex, created: false }; this.requests.set(r.requestId, r); return { record: r, created: true }; }
  async getRequest(siteId: string, id: string) { const r = this.requests.get(id); return r && r.siteId === siteId ? r : null; }
  async getRequestById(id: string) { return this.requests.get(id) ?? null; }
  async findRequestByKey(siteId: string, key: string) { return [...this.requests.values()].find((x) => x.siteId === siteId && x.requestKey === key) ?? null; }
  async updateRequest(id: string, v: number, patch: Parameters<LabSiteStore['updateRequest']>[2]) { const r = this.requests.get(id); if (!r || r.version !== v) throw new LabStoreConflict(id); const n = { ...r, ...patch, version: v + 1, updatedAt: new Date().toISOString() }; this.requests.set(id, n); return n; }
  async listRequestsByState(siteId: string, states: RequestState[]) { return [...this.requests.values()].filter((r) => r.siteId === siteId && states.includes(r.state)); }
  async createOrder(r: LabSiteOrderRecord) {
    const ex = [...this.orders.values()].find((x) => x.siteId === r.siteId && x.requestKey === r.requestKey) ?? [...this.orders.values()].find((x) => x.quoteId === r.quoteId);
    if (ex) return { record: ex, created: false };
    const dup = r.serviceRequestId ? [...this.orders.values()].find((x) => x.serviceRequestId === r.serviceRequestId && !['DECLINED', 'EXPIRED', 'CANCELLED'].includes(x.journey.request)) : null;
    if (dup) return { record: dup, created: false, conflict: 'REQUEST_ALREADY_ORDERED' as const };
    this.orders.set(r.orderId, r); return { record: r, created: true };
  }
  async getOrder(siteId: string, id: string) { const r = this.orders.get(id); return r && r.siteId === siteId ? r : null; }
  async findOrderByKey(siteId: string, key: string) { return [...this.orders.values()].find((x) => x.siteId === siteId && x.requestKey === key) ?? null; }
  async findOrderByBooking(bookingId: string) { return [...this.orders.values()].find((x) => x.bookingId === bookingId) ?? null; }
  async findOrderByQuote(quoteId: string) { return [...this.orders.values()].find((x) => x.quoteId === quoteId) ?? null; }
  async updateOrder(id: string, v: number, patch: Parameters<LabSiteStore['updateOrder']>[2]) { const r = this.orders.get(id); if (!r || r.version !== v) throw new LabStoreConflict(id); const n = { ...r, ...patch, version: v + 1, updatedAt: new Date().toISOString() }; this.orders.set(id, n); return n; }
  async listOrdersByOwner(siteId: string, sub: string) { return [...this.orders.values()].filter((r) => r.siteId === siteId && r.ownerSub === sub); }
  async listOrdersBySite(siteId: string, limit: number) { return [...this.orders.values()].filter((r) => r.siteId === siteId).reverse().slice(0, limit); }
  async listOpenOrders(limit: number) { return [...this.orders.values()].filter((r) => isOpenJourney(r.journey)).slice(0, limit); }
}

export interface World { lab: FakeLab; store: MemoryLabStore; svc: LabSiteService; gateway: AdapterGateway; clock: { now: Date }; serves: Map<string, boolean>; call: <T>(scope: SiteScope, op: Parameters<AdapterGateway['call']>[1], input: unknown, o?: Partial<{ actor: CallContext['actor']; key: string; correlationId: string; locale: string }>) => Promise<T> }
export const GUEST = (id = 'sess-1'): CallContext['actor'] => ({ kind: 'GUEST', subjectId: id });
export const PASSPORT = (sub = 'u-pat-1'): CallContext['actor'] => ({ kind: 'PASSPORT', subjectId: sub });
export const CONTACT = { name: 'Test Patient', phone: '+201000000001' };

export function buildWorld(): World {
  const lab = new FakeLab(); const store = new MemoryLabStore(); const clock = { now: T0 }; let n = 0;
  lab.scopes.set('site-a', { registrationId: 'reg-a', labIds: ['lab-1', 'lab-2'], labNames: { 'lab-1': { en: 'Lab One', ar: 'معمل واحد' }, 'lab-2': { en: 'Lab Two', ar: null } } });
  lab.scopes.set('site-a2', { registrationId: 'reg-a', labIds: ['lab-2'], labNames: { 'lab-2': { en: 'Lab Two', ar: null } } });
  lab.scopes.set('site-b', { registrationId: 'reg-b', labIds: ['lab-9'], labNames: { 'lab-9': { en: 'Other Lab', ar: null } } });
  for (const l of ['lab-1', 'lab-2', 'lab-9']) { lab.catalog.set(l, CATALOG(l)); lab.slotsBy.set(`${l}|WALK_IN`, [slot(9), slot(10), slot(11)]); lab.slotsBy.set(`${l}|HOME`, [slot(14), slot(15)]); }
  const serves = new Map<string, boolean>([['site-a', true], ['site-a2', true], ['site-b', true]]);
  const deps: LabSiteDeps = {
    backend: lab, store, now: () => clock.now, newId: (p) => `${p}_${++n}`, leadMinutes: 30,
    siteFacts: async (id) => (serves.has(id) ? { siteServes: serves.get(id)!, canonicalHost: `${id}.test.kiorly.example`, hostOrigin: 'INCLUDED', slug: id, locale: 'ar' } : null),
    issueHandoff: async (i) => (i.facts.siteServes && i.facts.canonicalHost ? { ok: true, url: `https://app.test.kiorly.example/handoff/${createHash('sha256').update(i.returnPath).digest('hex').slice(0, 12)}`, expiresAt: new Date(clock.now.getTime() + 300_000).toISOString() } : { ok: false, code: 'SITE_NOT_SERVING' }),
  };
  const svc = new LabSiteService(deps);
  const gateway = new AdapterGateway(undefined, (() => { let c = 0; return () => `corr-${++c}`; })());
  gateway.register(new LabSiteAdapter(svc));
  let k = 0;
  const call: World['call'] = (scope, op, input, o = {}) => gateway.call({ ...scope, product: 'LAB', source: 'DIRECT' }, op, { locale: o.locale ?? 'ar', actor: o.actor ?? GUEST(), ...(o.key ? { idempotencyKey: o.key } : {}), ...(o.correlationId ? { correlationId: o.correlationId } : {}) }, input) as Promise<never>;
  void k;
  return { lab, store, svc, gateway, clock, serves, call };
}
