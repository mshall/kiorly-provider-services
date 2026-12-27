import { randomBytes } from 'node:crypto';
import { MemoryBookingSiteStore } from '../provider-site-booking/provider-site-booking-public';
import { ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import type { CallContext } from '../provider-sites/provider-sites-public';
import { overlaps, isHolding, type NursingProviderRow, type StaffRecord, type VisitRecord } from './nursing-site-core';
import {
  NursingStoreConflict, type Charge, type ChargeState, type ClaimResult, type EventRecord, type FamilyDecision, type NursingSiteBackend, type NursingSiteDeps, type NursingSiteStore, type NursingTarget,
  type RequestRecord, type SiteScope, type StaffAuthPort, type StoredQuote,
} from './nursing-site.ports';
import { NursingSiteService } from './nursing-site.service';

/** In-memory store with the same atomicity rules as the SQL store: claims are checked and inserted in one synchronous step. */
export class MemoryNursingStore implements NursingSiteStore {
  quotes = new Map<string, StoredQuote>(); requests = new Map<string, RequestRecord>(); staff = new Map<string, StaffRecord>(); visits = new Map<string, VisitRecord>(); events = new Map<string, EventRecord>();
  async saveQuote(q: StoredQuote) { this.quotes.set(q.quoteId, { ...q }); }
  async getQuote(id: string) { const q = this.quotes.get(id); return q ? { ...q } : null; }
  async createRequest(r: RequestRecord) {
    for (const x of this.requests.values()) if (x.siteId === r.siteId && x.requestKey === r.requestKey) return { record: structuredClone(x), created: false };
    this.requests.set(r.requestId, structuredClone(r)); return { record: structuredClone(r), created: true };
  }
  async getRequest(siteId: string, id: string) { const r = this.requests.get(id); return r && r.siteId === siteId ? structuredClone(r) : null; }
  async findByRequestKey(siteId: string, key: string) { for (const x of this.requests.values()) if (x.siteId === siteId && x.requestKey === key) return structuredClone(x); return null; }
  async updateRequest(id: string, expected: number, patch: Partial<RequestRecord>) {
    const cur = this.requests.get(id); if (!cur || cur.version !== expected) throw new NursingStoreConflict(id);
    const next = { ...cur, ...structuredClone(patch), version: cur.version + 1 } as RequestRecord; this.requests.set(id, next); return structuredClone(next);
  }
  async listRequestsByOwner(siteId: string, sub: string) { return [...this.requests.values()].filter((r) => r.siteId === siteId && r.requesterSub === sub).map((r) => structuredClone(r)); }
  async listOpenRequests(siteId: string, limit: number) { return [...this.requests.values()].filter((r) => r.siteId === siteId && r.open).slice(0, limit).map((r) => structuredClone(r)); }
  async listSiteRequests(siteId: string, limit: number) { return [...this.requests.values()].filter((r) => r.siteId === siteId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map((r) => structuredClone(r)); }
  async listOpenRequestsAll(limit: number) { return [...this.requests.values()].filter((r) => r.open).slice(0, limit).map((r) => structuredClone(r)); }
  async upsertStaff(s: StaffRecord) { this.staff.set(`${s.providerId}|${s.staffId}`, structuredClone(s)); return structuredClone(s); }
  async getStaff(providerId: string, staffId: string) { const s = this.staff.get(`${providerId}|${staffId}`); return s ? structuredClone(s) : null; }
  async listStaff(providerIds: readonly string[]) { return [...this.staff.values()].filter((s) => providerIds.includes(s.providerId)).map((s) => structuredClone(s)); }
  async claimVisit(v: VisitRecord, opts: { replacing?: string } = {}): Promise<ClaimResult> {
    const mine = { from: v.blockFrom, to: v.blockTo };
    for (const o of this.visits.values()) {
      if (o.visitId === opts.replacing) continue;
      if (o.requestId === v.requestId && o.seq === v.seq && (isHolding(o.status) || o.consumed)) return { ok: false, reason: 'SEQ_ALREADY_ASSIGNED', conflictingVisitId: o.visitId };
      if (o.staffId === v.staffId && isHolding(o.status) && overlaps(mine, { from: o.blockFrom, to: o.blockTo })) return { ok: false, reason: 'STAFF_CONFLICT', conflictingVisitId: o.visitId };
    }
    for (const o of this.visits.values()) if (o.siteId === v.siteId && o.assignKey === v.assignKey) return { ok: true, visit: structuredClone(o) };
    this.visits.set(v.visitId, structuredClone(v)); return { ok: true, visit: structuredClone(v) };
  }
  async getVisit(siteId: string, id: string) { const v = this.visits.get(id); return v && v.siteId === siteId ? structuredClone(v) : null; }
  async findVisitByAssignKey(siteId: string, k: string) { for (const v of this.visits.values()) if (v.siteId === siteId && v.assignKey === k) return structuredClone(v); return null; }
  async updateVisit(id: string, expected: number, patch: Partial<VisitRecord>) {
    const cur = this.visits.get(id); if (!cur || cur.version !== expected) throw new NursingStoreConflict(id);
    const next = { ...cur, ...structuredClone(patch), version: cur.version + 1 } as VisitRecord; this.visits.set(id, next); return structuredClone(next);
  }
  async listVisits(siteId: string, requestId: string) { return [...this.visits.values()].filter((v) => v.siteId === siteId && v.requestId === requestId).map((v) => structuredClone(v)); }
  async listHoldingVisitsOfStaff(staffId: string, from: string, to: string) { return [...this.visits.values()].filter((v) => v.staffId === staffId && isHolding(v.status) && overlaps({ from, to }, { from: v.blockFrom, to: v.blockTo })).map((v) => structuredClone(v)); }
  async listHoldingVisitsOfProviders(ids: readonly string[], from: string, to: string) { return [...this.visits.values()].filter((v) => ids.includes(v.providerId) && isHolding(v.status) && overlaps({ from, to }, { from: v.blockFrom, to: v.blockTo })).map((v) => structuredClone(v)); }
  async appendEvent(e: EventRecord) { const k = `${e.siteId}|${e.eventKey}`; if (this.events.has(k)) return false; this.events.set(k, structuredClone(e)); return true; }
  async listEvents(siteId: string, requestId: string) { return [...this.events.values()].filter((e) => e.siteId === siteId && e.requestId === requestId).map((e) => structuredClone(e)); }
}

export interface FamilyGrant { holder: string; personKey: string; subjectSub: string; permissions: Set<'BOOK' | 'VIEW' | 'PAY'>; active: boolean }
/** Synthetic backend: two tenants, family authority that can be revoked, address book, and a payment ledger. Fictional providers only. */
export class FakeNursingBackend implements NursingSiteBackend {
  providers: Array<NursingProviderRow & { orgId: string; branchId: string | null }> = [];
  grants: FamilyGrant[] = []; addresses = new Map<string, { sub: string; district: string }>();
  charges = new Map<string, { amountMinor: number; currency: string; state: ChargeState; refunded: number; requestId: string }>(); refundKeys = new Map<string, number>();
  guests: string[] = []; chargeCalls = 0; refundCalls = 0;
  async scope(s: SiteScope): Promise<NursingTarget> {
    const rows = this.providers.filter((p) => p.orgId === s.organizationId && (s.branchId ? p.branchId === s.branchId : true));
    return { providerIds: rows.map((p) => p.providerId), clinicIds: [...new Set(rows.map((p) => p.clinicId))] };
  }
  async listProviders(t: NursingTarget) { return this.providers.filter((p) => t.providerIds.includes(p.providerId)).map(({ orgId: _o, branchId: _b, ...p }) => structuredClone(p)); }
  async getProvider(t: NursingTarget, id: string) { return (await this.listProviders(t)).find((p) => p.providerId === id) ?? null; }
  async ensureGuest(i: { sub: string }) { this.guests.push(i.sub); }
  async familyAuthorize(actor: string, key: string | null, perm: 'BOOK' | 'VIEW' | 'PAY'): Promise<FamilyDecision> {
    const g = this.grants.find((x) => x.holder === actor && x.personKey === key);
    if (!g || !g.active) return { allowed: false, code: 'PERSON_NOT_AVAILABLE', subjectSub: null, subjectKey: null };
    if (!g.permissions.has(perm)) return { allowed: false, code: 'PERMISSION_NOT_GRANTED', subjectSub: null, subjectKey: null };
    return { allowed: true, code: 'OK', subjectSub: g.subjectSub, subjectKey: g.personKey };
  }
  async addressDistrict(sub: string, ref: string) { const a = this.addresses.get(ref); return a && a.sub === sub ? a.district : null; }
  async createCharge(i: { requestId: string; chargeKey: string; amountMinor: number; currency: string }): Promise<Charge> {
    this.chargeCalls++; const reference = `pay_${i.chargeKey}`;
    if (!this.charges.has(reference)) this.charges.set(reference, { amountMinor: i.amountMinor, currency: i.currency, state: 'CREATED', refunded: 0, requestId: i.requestId });
    return { reference, amountMinor: i.amountMinor, currency: i.currency, expiresAt: new Date(Date.now() + 1_800_000).toISOString() };
  }
  async chargeState(ref: string): Promise<ChargeState> { return this.charges.get(ref)?.state ?? 'UNKNOWN'; }
  async refund(i: { reference: string; amountMinor: number; key: string }) {
    this.refundCalls++;
    if (this.refundKeys.has(i.key)) return { refundedMinor: this.refundKeys.get(i.key)! };
    const c = this.charges.get(i.reference); if (!c) return { refundedMinor: 0 };
    const amt = Math.min(i.amountMinor, c.amountMinor - c.refunded); c.refunded += amt; c.state = c.refunded >= c.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED'; this.refundKeys.set(i.key, amt); return { refundedMinor: amt };
  }
  async claimGuest(guest: string, sub: string) { void guest; void sub; return 1; }
}

export class FakeStaffAuth implements StaffAuthPort {
  map = new Map<string, { roles: Set<'DISPATCHER' | 'NURSE'>; staffId: string | null; branchIds: string[] | null; orgId?: string }>();
  async rolesOf(sub: string, s: SiteScope) { const m = this.map.get(sub); return m && (!m.orgId || m.orgId === s.organizationId) ? { roles: m.roles as ReadonlySet<'DISPATCHER' | 'NURSE'>, staffId: m.staffId, branchIds: m.branchIds } : { roles: new Set<'DISPATCHER' | 'NURSE'>(), staffId: null, branchIds: null }; }
}

export const SITE: SiteScope = { siteId: 'site-n1', organizationId: 'org-n1', branchId: null };
export const SITE_B: SiteScope = { siteId: 'site-n2', organizationId: 'org-n2', branchId: null };
export const BRANCH_SITE: SiteScope = { siteId: 'site-n1-giza', organizationId: 'org-n1', branchId: 'br-giza' };

/** Cairo is UTC+2 in the fixtures; staff are available Sunday to Thursday 09:00 to 18:00 local. */
export const WEEKDAYS = [0, 1, 2, 3, 4].map((dow) => ({ dow, fromMin: 9 * 60, toMin: 18 * 60 }));
export function provider(over: Partial<NursingProviderRow> & { providerId: string }, orgId = 'org-n1', branchId: string | null = null): NursingProviderRow & { orgId: string; branchId: string | null } {
  return {
    clinicId: `cl-${over.providerId}`, status: 'LIVE', market: 'EG', nameEn: 'Sunrise Home Care', nameAr: 'سنرايز للرعاية المنزلية', edition: 'NURSE',
    coverageDistricts: ['nasr-city', 'heliopolis', 'maadi'], travelFeeMinor: 10_000, travelFeeByDistrict: { maadi: 15_000 }, currency: 'EGP',
    services: [
      { typeId: 'inj', nameEn: 'Injection at home', nameAr: 'حقن منزلي', amountMinor: 30_000, currency: 'EGP', durationMinutes: 30, minCredential: 'LPN' },
      { typeId: 'iv', nameEn: 'IV therapy', nameAr: 'محاليل وريدية', amountMinor: 80_000, currency: 'EGP', durationMinutes: 60, minCredential: 'RN' },
    ],
    packages: [{ packageId: 'wound5', typeId: 'inj', nameEn: 'Wound care x5', nameAr: 'عناية بالجروح x5', visits: 5, priceMinor: 120_000, currency: 'EGP', validDays: 30 }],
    recurrence: { enabled: true, maxVisitsPerWeek: 3, maxWeeks: 8 }, cancellationHours: 24, noShowConsumesVisit: true, cancellationPolicy: null, ...over, orgId, branchId,
  };
}
export const staffRec = (staffId: string, providerId: string, over: Partial<StaffRecord> = {}): Omit<StaffRecord, 'version' | 'siteScope'> => ({
  staffId, providerId, active: true, publicFirstName: 'Mona', credential: { kind: 'RN', verified: true, validUntil: '2030-01-01T00:00:00.000Z' }, districts: ['nasr-city', 'heliopolis', 'maadi'], weekly: WEEKDAYS,
  tzOffsetMinutes: 120, travelBufferMinutes: 30, leaves: [], ...over,
});

export class Clock { constructor(public t: Date = new Date('2027-01-03T08:00:00.000Z')) {} now = () => new Date(this.t); advance(ms: number) { this.t = new Date(this.t.getTime() + ms); } }

export function buildNursing(o: { directBps?: number } = {}) {
  const clock = new Clock(); const backend = new FakeNursingBackend(); const store = new MemoryNursingStore(); const staffAuth = new FakeStaffAuth();
  backend.providers.push(provider({ providerId: 'prv-1' }));
  let n = 0; const served = new Set<string>(['site-n1', 'site-n1-giza', 'site-n2']);
  const deps: NursingSiteDeps = {
    backend, store, staffAuth, now: clock.now, newId: (p) => `${p}_${++n}_${randomBytes(3).toString('hex')}`, requestExpiryHours: 48,
    siteFacts: async (siteId) => (served.has(siteId) ? { siteServes: true, canonicalHost: `${siteId}.sites.test.kiorly.com`, hostOrigin: 'INCLUDED', slug: siteId, locale: 'ar' } : null),
    directAgreement: async () => ({ version: 'direct-none-v1', contracted: !!o.directBps, percentBps: o.directBps ?? 0 }),
  };
  const siteBooking = new ProviderSiteBookingService(new MemoryBookingSiteStore(), 'https://app.test.kiorly.example', clock.now);
  const svc = new NursingSiteService(deps, siteBooking);
  const ctx = (over: Partial<CallContext> & { guest?: string; sub?: string; site?: SiteScope } = {}): CallContext => {
    const site = over.site ?? SITE;
    return { siteId: site.siteId, organizationId: site.organizationId, branchId: site.branchId, product: 'NURSING', locale: 'ar', correlationId: over.correlationId ?? `corr-${++n}`, source: 'DIRECT',
      actor: over.guest ? { kind: 'GUEST', subjectId: over.guest } : { kind: over.actor?.kind ?? 'PASSPORT', subjectId: over.sub ?? 'sub-patient-1' }, ...(over.idempotencyKey ? { idempotencyKey: over.idempotencyKey } : {}) };
  };
  return { clock, backend, store, staffAuth, svc, ctx, deps, served };
}
export type Rig = ReturnType<typeof buildNursing>;
