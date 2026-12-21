import { AdapterError, AdapterGateway, checkAdapterDeclaration, validateSiteModel, MODULE_REGISTRY } from '../provider-sites/provider-sites-public';
import { DIRECT_SOURCE } from '../provider-site-booking/provider-site-booking-public';
import { NURSING_OPERATIONS, NursingSiteAdapter } from './nursing-site.adapter';
import { nursingPresetModel } from './nursing-preset';
import {
  blockSpan, checkCoverage, checkRecurrence, findPreciseKey, moveVisit, overlaps, parseRef, priceVisits, reconcile, refOf, staffCanTake, visitValue, withinWeekly,
  type StaffRecord,
} from './nursing-site-core';
import { NursingSiteError } from './nursing-site.service';
import { BRANCH_SITE, SITE, SITE_B, buildNursing, provider, staffRec, type Rig } from './nursing-site.testkit';
import type { SiteScope } from './nursing-site.ports';

const MON = (h: number, m = 0, day = 4) => new Date(Date.UTC(2027, 0, day, h, m)).toISOString();
const WINDOW = { preferredFrom: MON(8), preferredTo: MON(12) };
const svcRef = (id = 'prv-1', t = 'inj') => refOf({ kind: 'SERVICE', providerId: id, typeId: t });
const pkgRef = (id = 'prv-1', k = 'wound5') => refOf({ kind: 'PACKAGE', providerId: id, packageId: k });

async function code(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { if (e instanceof NursingSiteError) return e.code; if (e instanceof AdapterError) return String((e.detail as { code?: string } | undefined)?.code ?? e.code); throw e; }
  return 'NO_ERROR';
}
async function detail(p: Promise<unknown>): Promise<Record<string, any>> { try { await p; } catch (e) { return ((e as NursingSiteError).detail ?? {}) as Record<string, any>; } return {}; }

function staffUp(rig: Rig) {
  rig.staffAuth.map.set('disp-1', { roles: new Set(['DISPATCHER']), staffId: null, branchIds: null, orgId: 'org-n1' });
  rig.staffAuth.map.set('nurse-1', { roles: new Set(['NURSE']), staffId: 'st-1', branchIds: null, orgId: 'org-n1' });
  rig.staffAuth.map.set('nurse-2', { roles: new Set(['NURSE']), staffId: 'st-2', branchIds: null, orgId: 'org-n1' });
  rig.backend.addresses.set('addr-1', { sub: 'sub-patient-1', district: 'nasr-city' });
  return Promise.all([
    rig.svc.upsertStaff('disp-1', SITE, staffRec('st-1', 'prv-1')),
    rig.svc.upsertStaff('disp-1', SITE, staffRec('st-2', 'prv-1', { publicFirstName: 'Hana' })),
  ]);
}

interface BookOpts { sub?: string; guest?: string; ref?: string; visits?: number; perWeek?: number; district?: string; key?: string; person?: string; addressRef?: string; durationMinutes?: number; site?: SiteScope; actorKind?: 'PASSPORT' | 'DELEGATE' }
async function book(rig: Rig, o: BookOpts = {}) {
  const base = o.guest ? { guest: o.guest } : { sub: o.sub ?? 'sub-patient-1', actor: { kind: o.actorKind ?? 'PASSPORT' as const } };
  const mk = (extra: { idempotencyKey?: string } = {}) => rig.ctx({ ...(base as object), site: o.site ?? SITE, ...extra } as never);
  const quote = await rig.svc.quote(mk(), { serviceRefs: [o.ref ?? svcRef()], district: o.district ?? 'nasr-city', visits: o.visits ?? 1, perWeek: o.perWeek ?? 1, ...(o.durationMinutes ? { durationMinutes: o.durationMinutes } : {}) });
  const ack = await rig.svc.request(mk({ idempotencyKey: o.key ?? `k-${quote.quoteId}` }), {
    quoteId: quote.quoteId, ...(o.guest ? { contact: { name: 'Test Patient', phone: '+201000000001' } } : {}),
    payload: { consent: true, careNeed: 'INJECTION', ...WINDOW, ...(o.person ? { person: o.person } : {}), ...(o.addressRef ? { addressRef: o.addressRef } : {}) },
  });
  return { quote, ack, ctx: mk };
}
/** Request with a saved address, reviewed eligible, first visit assigned to st-1. */
async function eligible(rig: Rig, o: BookOpts & { staffId?: string; at?: string; accept?: boolean } = {}) {
  const b = await book(rig, { addressRef: 'addr-1', ...o });
  await rig.svc.reviewEligibility('disp-1', SITE, b.ack.requestId, { decision: 'ELIGIBLE' }, 'rv1');
  const visit = await rig.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: o.staffId ?? 'st-1', startsAt: o.at ?? MON(8) }, 'as1');
  if (o.accept) await rig.svc.accept(o.staffId === 'st-2' ? 'nurse-2' : 'nurse-1', SITE, visit.visitId, 'ac1');
  return { ...b, visit };
}

describe('V6-L Nursing: adapter contract and the gateway', () => {
  it('declares every operation and passes the contract check', () => {
    const r = buildNursing();
    expect(checkAdapterDeclaration(new NursingSiteAdapter(r.svc))).toEqual([]);
    expect(Object.values(NURSING_OPERATIONS).every((x) => x.support === 'SUPPORTED')).toBe(true);
  });
  it('runs the journey through AdapterGateway: client money refused, idempotent request, key reuse with another input refused', async () => {
    const r = buildNursing(); await staffUp(r);
    const gw = new AdapterGateway(); gw.register(new NursingSiteAdapter(r.svc));
    const scope = { ...SITE, product: 'NURSING' as const, source: 'DIRECT' as const };
    const actor = { kind: 'PASSPORT' as const, subjectId: 'sub-patient-1' };
    expect(await code(gw.call(scope, 'QUOTE', { locale: 'ar', actor }, { serviceRefs: [svcRef()], district: 'nasr-city', price: 1 }))).toBe('CLIENT_PRICE_REJECTED');
    const q: any = await gw.call(scope, 'QUOTE', { locale: 'ar', actor }, { serviceRefs: [svcRef()], district: 'nasr-city', visits: 1 });
    expect(q.total.amountMinor).toBe(40_000);
    const input = { quoteId: q.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } };
    const a1: any = await gw.call(scope, 'REQUEST', { locale: 'ar', actor, idempotencyKey: 'idem-1' }, input);
    const a2: any = await gw.call(scope, 'REQUEST', { locale: 'ar', actor, idempotencyKey: 'idem-1' }, input);
    expect(a2.requestId).toBe(a1.requestId); expect(a1.state).toBe('RECEIVED'); expect(a1.expectedResponse).toBe('ELIGIBILITY_REVIEW');
    expect(await code(gw.call(scope, 'REQUEST', { locale: 'ar', actor, idempotencyKey: 'idem-1' }, { ...input, payload: { ...input.payload, careNeed: 'WOUND_CARE' } }))).toBe('IDEMPOTENCY_MISMATCH');
    expect(await code(gw.call(scope, 'REQUEST', { locale: 'ar', actor }, input))).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(r.store.requests.size).toBe(1);
  });
});

describe('V6-L Nursing: dedicated site, catalogue and approximate location first', () => {
  it('publishes a home-care catalogue: services, coverage, price, travel fee, recurring visits and packages, and no staff names', async () => {
    const r = buildNursing(); await staffUp(r);
    const c: any = await r.svc.catalog(r.ctx({ guest: 'g1' }), {});
    const kinds = c.items.map((i: any) => i.kind).sort();
    expect(kinds).toEqual(['PACKAGE', 'SERVICE', 'SERVICE']);
    const inj = c.items.find((i: any) => i.ref === svcRef());
    expect(inj.price.perVisitMinor).toBe(30_000); expect(inj.travelFee).toEqual({ fromMinor: 10_000, toMinor: 15_000, currency: 'EGP', perVisit: true }); expect(inj.recurring).toBe(true);
    expect(c.coverage).toEqual({ districts: ['heliopolis', 'maadi', 'nasr-city'], granularity: 'DISTRICT' });
    expect(c.items.find((i: any) => i.kind === 'PACKAGE').visits).toBe(5);
    expect(c.routes.map((x: any) => x.page)).toEqual(expect.arrayContaining(['HOME', 'COVERAGE', 'PACKAGES', 'REQUEST', 'FAMILY_REQUEST']));
    expect(JSON.stringify(c)).not.toMatch(/st-1|Mona|staffId/);
  });
  it('has a dedicated Nursing preset that the engine accepts and that is not a doctor page', () => {
    const m = nursingPresetModel({ organizationId: 'org-n1', displayNameI18n: { en: 'Sunrise Home Care', ar: 'سنرايز' } });
    expect(validateSiteModel(m)).toEqual([]);
    expect(m.products).toHaveLength(1); expect(m.products[0]!.product).toBe('NURSING'); expect(m.products[0]!.routePrefix).toBe('/nursing');
    expect(m.pages.map((p) => p.slug)).toEqual(['', 'services', 'coverage', 'packages', 'request', 'family']);
    const mods = m.products[0]!.moduleRefs;
    expect(mods.every((x) => x.startsWith('nursing.') || x === 'platform.portal_handoff')).toBe(true);
    expect(mods.every((x) => MODULE_REGISTRY[x]?.product === 'NURSING' || MODULE_REGISTRY[x]?.product === 'PLATFORM')).toBe(true);
    expect(m.pages.flatMap((p) => p.sections).some((s) => s.type === 'TEAM')).toBe(false);
    expect(m.theme.templateId).toBe('tpl-nursing-calm-v1');
  });
  it('asks for the approximate area first: no district, no quote and no availability', async () => {
    const r = buildNursing(); await staffUp(r);
    expect(await code(r.svc.quote(r.ctx(), { serviceRefs: [svcRef()] }))).toBe('DISTRICT_REQUIRED');
    expect(await code(r.svc.resources(r.ctx(), { serviceRef: svcRef(), from: MON(7), to: MON(16) }))).toBe('DISTRICT_REQUIRED');
    expect(await code(r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: '12 Tahrir Street, flat 4' }))).toBe('DISTRICT_REQUIRED');
  });
  it('refuses an out-of-area address with the covered districts and in-zone alternatives, and stores nothing', async () => {
    const r = buildNursing(); await staffUp(r);
    r.backend.providers.push(provider({ providerId: 'prv-far', coverageDistricts: ['sheikh-zayed'] }, 'org-n1'));
    r.backend.providers.push(provider({ providerId: 'prv-alt', coverageDistricts: ['sheikh-zayed', 'maadi'] }, 'org-n1'));
    const d = await detail(r.svc.quote(r.ctx(), { serviceRefs: [svcRef('prv-far')], district: 'maadi' }));
    expect(d.covered).toEqual(['sheikh-zayed']); expect(d.alternatives.map((a: any) => a.provider)).toEqual(['prv-alt', 'prv-1'].filter((x) => x !== 'prv-far').slice(0, 3).sort((a: string, b: string) => b.localeCompare(a)).sort());
    expect(await code(r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'zamalek' }))).toBe('OUT_OF_COVERAGE');
    expect(r.store.quotes.size).toBe(0); expect(r.store.requests.size).toBe(0);
    expect(checkCoverage('Nasr City', ['nasr-city'])).toEqual({ ok: true, district: 'nasr-city' });
  });
  it('refuses a precise address, coordinates, documents or free text on the public path and points to the secure flow', async () => {
    const r = buildNursing(); await staffUp(r);
    const quote = await r.svc.quote(r.ctx({ guest: 'g1' }), { serviceRefs: [svcRef()], district: 'nasr-city' });
    for (const bad of [{ address: '12 Tahrir St' }, { location: { lat: 30.1, lng: 31.3 } }, { documents: ['x'] }, { nested: { street: 'a' } }]) {
      const e = await detail(r.svc.request(r.ctx({ guest: 'g1', idempotencyKey: `k-${JSON.stringify(bad).length}` }), { quoteId: quote.quoteId, contact: { name: 'Test Patient', phone: '+201000000001' }, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW, ...bad } }));
      expect(e.secureFlow).toBe('PORTAL_HANDOFF');
    }
    expect(findPreciseKey({ a: { b: [{ Latitude: 1 }] } })).toBe('$.a.b[0].Latitude');
    expect(r.store.requests.size).toBe(0);
  });
  it('lets only a signed-in account attach a saved address, and only in the quoted district', async () => {
    const r = buildNursing(); await staffUp(r);
    const g = await r.svc.quote(r.ctx({ guest: 'g1' }), { serviceRefs: [svcRef()], district: 'nasr-city' });
    expect(await code(r.svc.request(r.ctx({ guest: 'g1', idempotencyKey: 'a' }), { quoteId: g.quoteId, contact: { name: 'Test Patient', phone: '+201000000001' }, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW, addressRef: 'addr-1' } }))).toBe('SIGN_IN_REQUIRED_FOR_ADDRESS');
    r.backend.addresses.set('addr-maadi', { sub: 'sub-patient-1', district: 'maadi' });
    expect(await code(book(r, { addressRef: 'addr-maadi' }))).toBe('ADDRESS_DISTRICT_MISMATCH');
    r.backend.addresses.set('addr-other', { sub: 'someone-else', district: 'nasr-city' });
    expect(await code(book(r, { addressRef: 'addr-other' }))).toBe('ADDRESS_NOT_FOUND');
    const ok = await book(r, { addressRef: 'addr-1' });
    const s: any = await r.svc.status(ok.ctx(), ok.ack.requestId);
    expect(s.address).toEqual({ state: 'SECURE_REF', secureFlowRequired: false });
    expect(JSON.stringify(await r.store.getRequest(SITE.siteId, ok.ack.requestId))).not.toMatch(/Tahrir|"lat"|"lng"|"street"/);
  });
});

describe('V6-L Nursing: price, travel fee, recurring visits and packages', () => {
  it('prices on the server: per visit plus the district travel fee, mandatory fee included in the total', async () => {
    const r = buildNursing();
    const q: any = await r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'maadi' });
    expect(q.total).toEqual({ amountMinor: 45_000, currency: 'EGP' }); expect(q.mandatoryFees).toEqual([{ code: 'TRAVEL_FEE', amount: { amountMinor: 15_000, currency: 'EGP' } }]);
    expect(q.estimate).toBe(true); expect(q.paymentDue).toBe('AFTER_SCHEDULE_CONFIRMED');
    const long: any = await r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'nasr-city', durationMinutes: 60 });
    expect(long.total.amountMinor).toBe(70_000);
  });
  it('prices recurring visits and a package as published, with the travel fee charged per visit', async () => {
    const r = buildNursing();
    const rec: any = await r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'nasr-city', visits: 6, perWeek: 3 });
    expect(rec.total.amountMinor).toBe(6 * 30_000 + 6 * 10_000); expect(rec.lines).toMatchObject({ visits: 6, basis: 'PER_VISIT' });
    const pk: any = await r.svc.quote(r.ctx(), { serviceRefs: [pkgRef()], district: 'nasr-city' });
    expect(pk.total.amountMinor).toBe(120_000 + 5 * 10_000); expect(pk.lines).toMatchObject({ visits: 5, basis: 'PACKAGE' });
    expect(await code(r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'nasr-city', visits: 4, perWeek: 5 }))).toBe('RECURRENCE_INVALID');
    expect(await code(r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'nasr-city', visits: 40, perWeek: 3 }))).toBe('RECURRENCE_TOO_LONG');
    r.backend.providers[0]!.recurrence = { enabled: false, maxVisitsPerWeek: 3, maxWeeks: 8 };
    expect(await code(r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'nasr-city', visits: 2, perWeek: 1 }))).toBe('RECURRENCE_UNSUPPORTED');
    expect(checkRecurrence({ visits: 1, perWeek: 1 }, { enabled: false, maxVisitsPerWeek: 1, maxWeeks: 1 }).ok).toBe(true);
    expect(priceVisits({ unitFeeMinor: 100, travelFeeMinor: 10, visits: 3, currency: 'EGP' }).totalMinor).toBe(330);
  });
  it('refuses a stale price and an expired quote instead of charging the old one', async () => {
    const r = buildNursing();
    const q = await r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'nasr-city' });
    r.backend.providers[0]!.services[0]!.amountMinor = 35_000;
    const d = await detail(r.svc.request(r.ctx({ idempotencyKey: 'k1' }), { quoteId: q.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } }));
    expect(d.total).toEqual({ amountMinor: 45_000, currency: 'EGP' });
    r.backend.providers[0]!.services[0]!.amountMinor = 30_000;
    r.clock.advance(31 * 60_000);
    expect(await code(r.svc.request(r.ctx({ idempotencyKey: 'k2' }), { quoteId: q.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } }))).toBe('QUOTE_EXPIRED');
  });
  it('takes a quote only from the account that made it', async () => {
    const r = buildNursing();
    const q = await r.svc.quote(r.ctx({ sub: 'sub-a' }), { serviceRefs: [svcRef()], district: 'nasr-city' });
    expect(await code(r.svc.request(r.ctx({ sub: 'sub-b', idempotencyKey: 'k' }), { quoteId: q.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } }))).toBe('QUOTE_NOT_FOUND');
  });
});

describe('V6-L Nursing: requested visit is not an assigned visit', () => {
  it('a request is only RECEIVED: no staff, no time, no confirmation, nothing reserved', async () => {
    const r = buildNursing(); await staffUp(r);
    const b = await book(r, { addressRef: 'addr-1' });
    const s: any = await r.svc.status(b.ctx(), b.ack.requestId);
    expect(s.request).toBe('RECEIVED'); expect(s.assigned).toEqual([]); expect(s.eligibility.state).toBe('PENDING'); expect(s.actions).not.toContain('CONFIRM');
    expect(b.ack.reservationExpiresAt).toBeNull();
    expect(await code(r.svc.confirm(b.ctx(), { requestId: b.ack.requestId }))).toBe('NOT_READY_TO_CONFIRM');
    expect(await code(r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8) }, 'x'))).toBe('NOT_ELIGIBLE_YET');
  });
  it('shows an assigned visit only as pending until the staff member accepts, then the authorised staff view and never ids', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r);
    let s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.assigned[0]).toMatchObject({ seq: 1, state: 'PENDING_STAFF_ACCEPTANCE', startsAt: null, endsAt: null, staff: null });
    expect(await code(r.svc.confirm(e.ctx(), { requestId: e.ack.requestId }))).toBe('NOT_READY_TO_CONFIRM');
    await r.svc.accept('nurse-1', SITE, e.visit.visitId, 'ac1');
    s = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.assigned[0]).toMatchObject({ state: 'ACCEPTED', startsAt: MON(8), staff: { firstName: 'Mona', credential: 'RN' } });
    expect(s.actions).toContain('CONFIRM');
    const ack = await r.svc.confirm(e.ctx(), { requestId: e.ack.requestId });
    expect(ack.state).toBe('CONFIRMED');
    expect(JSON.stringify(s)).not.toMatch(/st-1|staffId|nurse-1/);
  });
  it('never exposes live staff location, ETA, phone or identifiers anywhere in the patient view', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    const s = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(JSON.stringify(s)).not.toMatch(/"(lat|lng|latitude|longitude|gps|eta|position|location|phone|staffId|providerId|clinicId)"/i);
    await r.svc.upsertStaff('disp-1', SITE, staffRec('st-1', 'prv-1', { publicFirstName: null }));
    const hidden: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(hidden.assigned[0].staff).toBeNull();
  });
  it('the eligibility review is required before assignment, needs a reason when not eligible, and a decline ends the request', async () => {
    const r = buildNursing(); await staffUp(r);
    const noAddr = await book(r);
    expect(await code(r.svc.reviewEligibility('disp-1', SITE, noAddr.ack.requestId, { decision: 'ELIGIBLE' }, 'r1'))).toBe('ADDRESS_NOT_IN_SECURE_FLOW');
    expect(await code(r.svc.reviewEligibility('disp-1', SITE, noAddr.ack.requestId, { decision: 'NEEDS_INFO' }, 'r2'))).toBe('REASON_REQUIRED');
    const out = await r.svc.reviewEligibility('disp-1', SITE, noAddr.ack.requestId, { decision: 'INELIGIBLE', reason: 'REQUIRES_FACILITY_CARE' }, 'r3');
    expect(out.journey.request).toBe('DECLINED'); expect(out.open).toBe(false);
    expect(await code(r.svc.assign('disp-1', SITE, noAddr.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8) }, 'a'))).toBe('REQUEST_CLOSED');
    const again = await r.svc.reviewEligibility('disp-1', SITE, noAddr.ack.requestId, { decision: 'INELIGIBLE', reason: 'REQUIRES_FACILITY_CARE' }, 'r3');
    expect(again.version).toBe(out.version);
  });
  it('attaches the address through the trusted portal for a signed-in requester only, and in the quoted district', async () => {
    const r = buildNursing(); await staffUp(r);
    const b = await book(r);
    expect(await code(r.svc.attachSecureAddress({ siteId: SITE.siteId, organizationId: SITE.organizationId, requestId: b.ack.requestId, claimantSub: 'intruder', addressRef: 'addr-1' }))).toBe('REQUEST_NOT_FOUND');
    expect((await r.svc.attachSecureAddress({ siteId: SITE.siteId, organizationId: SITE.organizationId, requestId: b.ack.requestId, claimantSub: 'sub-patient-1', addressRef: 'addr-1' })).attached).toBe(true);
    expect((await r.svc.attachSecureAddress({ siteId: SITE.siteId, organizationId: SITE.organizationId, requestId: b.ack.requestId, claimantSub: 'sub-patient-1', addressRef: 'addr-1' })).attached).toBe(false);
    const rv = await r.svc.reviewEligibility('disp-1', SITE, b.ack.requestId, { decision: 'ELIGIBLE' }, 'r1');
    expect(rv.eligibility).toBe('ELIGIBLE');
  });
  it('issues a portal handoff to the secure address page, sign-in for a guest and portal for an account, without personal data in the link', async () => {
    const r = buildNursing(); await staffUp(r);
    const g = await book(r, { guest: 'g1' });
    const hg = await r.svc.portalHandoff(g.ctx(), { requestId: g.ack.requestId });
    expect(hg.url).toMatch(/^https:\/\/app\.test\.kiorly\.example\/h\/ho_/); expect(hg.audience).toEqual({ siteId: SITE.siteId, branchId: null });
    const p = await book(r, { sub: 'sub-patient-1' });
    const hp = await r.svc.portalHandoff(p.ctx(), { requestId: p.ack.requestId });
    expect(hp.url).not.toMatch(/sub-patient|\+20|nasr/);
    expect(await code(r.svc.portalHandoff(g.ctx({ guest: 'other' } as never), { requestId: g.ack.requestId }))).toBe('REQUEST_NOT_FOUND');
  });
});

describe('V6-L Nursing: verified family member requests and caregiver revocation', () => {
  const grant = (r: Rig, over: Partial<{ permissions: Set<'BOOK' | 'VIEW' | 'PAY'>; active: boolean }> = {}) => {
    r.backend.grants.push({ holder: 'sub-cg', personKey: 'dep:mom', subjectSub: 'sub-mom', permissions: over.permissions ?? new Set(['BOOK', 'VIEW', 'PAY']), active: over.active ?? true });
    r.backend.addresses.set('addr-mom', { sub: 'sub-mom', district: 'nasr-city' });
  };
  it('lets a verified caregiver request for a family member with a preferred window and duration, held under the member', async () => {
    const r = buildNursing(); await staffUp(r); grant(r);
    const b = await book(r, { sub: 'sub-cg', person: 'dep:mom', addressRef: 'addr-mom', durationMinutes: 60 });
    const rec = (await r.store.getRequest(SITE.siteId, b.ack.requestId))!;
    expect(rec).toMatchObject({ requesterKind: 'FAMILY', requesterSub: 'sub-cg', subjectSub: 'sub-mom', durationMinutes: 60, addressState: 'SECURE_REF' });
    const s: any = await r.svc.status(b.ctx(), b.ack.requestId);
    expect(s.requested.requesterKind).toBe('FAMILY'); expect(s.requested.durationMinutes).toBe(60);
  });
  it('refuses a guest, an unknown person and a missing permission with the same answer', async () => {
    const r = buildNursing(); await staffUp(r); grant(r, { permissions: new Set(['VIEW']) });
    expect(await code(book(r, { guest: 'g1', person: 'dep:mom' }))).toBe('FAMILY_REQUIRES_VERIFIED_ACCOUNT');
    expect(await code(book(r, { sub: 'sub-cg', person: 'dep:mom' }))).toBe('FAMILY_NOT_AUTHORIZED');
    expect(await code(book(r, { sub: 'sub-cg', person: 'dep:nobody' }))).toBe('FAMILY_NOT_AUTHORIZED');
    expect(await code(book(r, { sub: 'sub-other', person: 'dep:mom' }))).toBe('FAMILY_NOT_AUTHORIZED');
  });
  it('removes the caregiver at once when the grant is revoked: no status, cancel or payment, while the visit stays with dispatch', async () => {
    const r = buildNursing(); await staffUp(r); grant(r);
    const b = await book(r, { sub: 'sub-cg', person: 'dep:mom', addressRef: 'addr-mom' });
    await r.svc.reviewEligibility('disp-1', SITE, b.ack.requestId, { decision: 'ELIGIBLE' }, 'r1');
    const v = await r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8) }, 'a1');
    await r.svc.accept('nurse-1', SITE, v.visitId, 'ac');
    expect((await r.svc.confirm(b.ctx(), { requestId: b.ack.requestId })).state).toBe('CONFIRMED');
    r.backend.grants[0]!.active = false; // revoked
    expect(await r.svc.status(b.ctx(), b.ack.requestId)).toBeNull();
    expect(await code(r.svc.cancel(b.ctx(), { requestId: b.ack.requestId }))).toBe('REQUEST_NOT_FOUND');
    expect(await code(r.svc.paymentReference(b.ctx(), { requestId: b.ack.requestId }))).toBe('REQUEST_NOT_FOUND');
    expect(await code(r.svc.portalHandoff(b.ctx(), { requestId: b.ack.requestId }))).toBe('REQUEST_NOT_FOUND');
    const q = await r.svc.dispatchQueue('disp-1', SITE);
    expect(q[0]!.requesterAuthority).toBe('REVOKED'); expect(q[0]!.visits[0]!.state).toBe('ACCEPTED');
  });
  it('separates book and pay permissions: a payer-less caregiver cannot open a payment', async () => {
    const r = buildNursing(); await staffUp(r); grant(r, { permissions: new Set(['BOOK', 'VIEW']) });
    const b = await book(r, { sub: 'sub-cg', person: 'dep:mom', addressRef: 'addr-mom' });
    await r.svc.reviewEligibility('disp-1', SITE, b.ack.requestId, { decision: 'ELIGIBLE' }, 'r1');
    const v = await r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8) }, 'a1'); await r.svc.accept('nurse-1', SITE, v.visitId, 'ac');
    await r.svc.confirm(b.ctx(), { requestId: b.ack.requestId });
    expect(await code(r.svc.paymentReference(b.ctx(), { requestId: b.ack.requestId }))).toBe('REQUEST_NOT_FOUND');
  });
});

describe('V6-L Nursing: workforce, assignment, conflicts and replacement', () => {
  const st = (over: Partial<StaffRecord> = {}): StaffRecord => ({ ...staffRec('x', 'prv-1'), siteScope: 'org-n1', version: 1, ...over });
  const need = { minCredential: 'LPN' as const, district: 'nasr-city', startsAt: MON(8), endsAt: MON(8, 30) };
  it('checks credential, district, availability and leave on the server, first failing rule wins', () => {
    expect(staffCanTake(st(), need)).toEqual({ ok: true });
    expect(staffCanTake(st({ active: false }), need)).toEqual({ ok: false, code: 'STAFF_INACTIVE' });
    expect(staffCanTake(st({ credential: { kind: 'RN', verified: false, validUntil: '2030-01-01T00:00:00Z' } }), need)).toEqual({ ok: false, code: 'CREDENTIAL_UNVERIFIED' });
    expect(staffCanTake(st({ credential: { kind: 'RN', verified: true, validUntil: '2027-01-04T08:10:00Z' } }), need)).toEqual({ ok: false, code: 'CREDENTIAL_EXPIRED' });
    expect(staffCanTake(st({ credential: { kind: 'NURSE_AIDE', verified: true, validUntil: '2030-01-01T00:00:00Z' } }), need)).toEqual({ ok: false, code: 'CREDENTIAL_TOO_LOW' });
    expect(staffCanTake(st({ districts: ['maadi'] }), need)).toEqual({ ok: false, code: 'DISTRICT_NOT_COVERED' });
    expect(staffCanTake(st({ leaves: [{ from: MON(0), to: MON(23) }] }), need)).toEqual({ ok: false, code: 'ON_LEAVE' });
    expect(staffCanTake(st(), { ...need, startsAt: MON(5), endsAt: MON(5, 30) })).toEqual({ ok: false, code: 'OUTSIDE_AVAILABILITY' });
    expect(withinWeekly(st(), MON(8, 0, 8), MON(8, 30, 8))).toBe(false); // Friday: not a working day
  });
  it('refuses to assign a staff member who cannot take the visit, and keeps the visit unassigned', async () => {
    const r = buildNursing(); await staffUp(r);
    await r.svc.upsertStaff('disp-1', SITE, staffRec('st-aide', 'prv-1', { credential: { kind: 'NURSE_AIDE', verified: true, validUntil: '2030-01-01T00:00:00Z' } }));
    const b = await book(r, { addressRef: 'addr-1' }); await r.svc.reviewEligibility('disp-1', SITE, b.ack.requestId, { decision: 'ELIGIBLE' }, 'r');
    const d = await detail(r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-aide', startsAt: MON(8) }, 'a'));
    expect(d.reason).toBe('CREDENTIAL_TOO_LOW');
    expect(await code(r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8, 0, 11) }, 'b'))).toBe('OUTSIDE_PREFERRED_WINDOW');
    expect(await code(r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 9, staffId: 'st-1', startsAt: MON(8) }, 'c'))).toBe('SEQ_INVALID');
    expect([...r.store.visits.values()]).toHaveLength(0);
  });
  it('prevents double assignment of one nurse, travel buffers included, and answers a replay with the same visit', async () => {
    const r = buildNursing(); await staffUp(r);
    const a = await eligible(r, { at: MON(8) });
    const b = await book(r, { addressRef: 'addr-1', sub: 'sub-patient-1', key: 'kb' }); await r.svc.reviewEligibility('disp-1', SITE, b.ack.requestId, { decision: 'ELIGIBLE' }, 'r');
    expect(await code(r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8, 15) }, 'x1'))).toBe('STAFF_CONFLICT'); // overlaps the visit itself
    expect(await code(r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8, 45) }, 'x2'))).toBe('STAFF_CONFLICT'); // inside the 30 minute travel buffer
    const ok = await r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(9, 30) }, 'x3'); // exactly buffer + visit clear
    expect(ok.staffId).toBe('st-1');
    expect((await r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(9, 30) }, 'x3')).visitId).toBe(ok.visitId);
    expect(await code(r.svc.assign('disp-1', SITE, b.ack.requestId, { seq: 1, staffId: 'st-2', startsAt: MON(10, 30) }, 'x4'))).toBe('SEQ_ALREADY_ASSIGNED');
    expect(overlaps(blockSpan(MON(8), MON(8, 30), 30), blockSpan(MON(9), MON(9, 30), 30))).toBe(true);
    void a;
  });
  it('lets exactly one of two racing dispatchers win the same nurse and time', async () => {
    const r = buildNursing(); await staffUp(r);
    const x = await book(r, { addressRef: 'addr-1', key: 'kx' }); const y = await book(r, { addressRef: 'addr-1', key: 'ky' });
    await r.svc.reviewEligibility('disp-1', SITE, x.ack.requestId, { decision: 'ELIGIBLE' }, 'rx'); await r.svc.reviewEligibility('disp-1', SITE, y.ack.requestId, { decision: 'ELIGIBLE' }, 'ry');
    const res = await Promise.allSettled([
      r.svc.assign('disp-1', SITE, x.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8) }, 'ax'), r.svc.assign('disp-1', SITE, y.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(8) }, 'ay'),
    ]);
    expect(res.filter((p) => p.status === 'fulfilled')).toHaveLength(1);
    expect([...r.store.visits.values()].filter((v) => v.staffId === 'st-1')).toHaveLength(1);
  });
  it('shows time windows only, never names, and removes a window once a nurse is booked', async () => {
    const r = buildNursing(); await staffUp(r);
    const before: any = await r.svc.resources(r.ctx(), { serviceRef: svcRef(), from: MON(7), to: MON(12), district: 'nasr-city' } as never);
    expect(before.options.length).toBeGreaterThan(0); expect(JSON.stringify(before)).not.toMatch(/st-|Mona/);
    await eligible(r, { at: MON(8) }); await eligible(r, { at: MON(8), staffId: 'st-2', sub: 'sub-2', key: 'k2' } as never).catch(() => undefined);
    const after: any = await r.svc.resources(r.ctx(), { serviceRef: svcRef(), from: MON(7), to: MON(10), district: 'nasr-city' } as never);
    expect(after.options.find((o: any) => o.startsAt === MON(8))).toBeUndefined();
    expect(await code(r.svc.resources(r.ctx(), { serviceRef: svcRef(), from: MON(7), to: MON(12), district: 'zamalek' } as never))).toBe('OUT_OF_COVERAGE');
  });
  it('reports a paused service as no availability and a lapsed credential as unavailable', async () => {
    const r = buildNursing(); await staffUp(r);
    await r.svc.upsertStaff('disp-1', SITE, staffRec('st-1', 'prv-1', { credential: { kind: 'RN', verified: true, validUntil: '2026-06-01T00:00:00Z' } }));
    await r.svc.upsertStaff('disp-1', SITE, staffRec('st-2', 'prv-1', { active: false }));
    const x: any = await r.svc.resources(r.ctx(), { serviceRef: svcRef(), from: MON(7), to: MON(16), district: 'nasr-city' } as never);
    expect(x).toEqual({ options: [], emptyReason: 'NO_AVAILABILITY' });
  });
  it('accepts and declines only by the assigned nurse; a declined visit frees the time and the sequence', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r);
    expect(await code(r.svc.accept('nurse-2', SITE, e.visit.visitId, 'z'))).toBe('VISIT_NOT_FOUND');
    expect(await code(r.svc.accept('disp-1', SITE, e.visit.visitId, 'z'))).toBe('FORBIDDEN');
    const d = await r.svc.decline('nurse-1', SITE, e.visit.visitId, 'd1');
    expect(d.status).toBe('DECLINED');
    const again = await r.svc.assign('disp-1', SITE, e.ack.requestId, { seq: 1, staffId: 'st-2', startsAt: MON(8) }, 'as2');
    expect(again.staffId).toBe('st-2');
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.assigned).toHaveLength(1);
  });
  it('replaces a nurse: new person checked and claimed first, old released after, handover recorded, patient told the nurse changed', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    const nv = await r.svc.replace('disp-1', SITE, e.visit.visitId, { newStaffId: 'st-2', reason: 'STAFF_UNAVAILABLE', checklist: ['ACCESS_NOTES_SHARED', 'CARE_PLAN_REVIEWED'], noteRef: 'note-1' }, 'rp1');
    expect(nv).toMatchObject({ staffId: 'st-2', status: 'ASSIGNED', replacedFrom: e.visit.visitId, handover: { fromStaffId: 'st-1', noteRef: 'note-1' } });
    expect((await r.store.getVisit(SITE.siteId, e.visit.visitId))!.status).toBe('REPLACED');
    expect((await r.svc.replace('disp-1', SITE, e.visit.visitId, { newStaffId: 'st-2', reason: 'STAFF_UNAVAILABLE' }, 'rp1')).visitId).toBe(nv.visitId); // idempotent
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.assigned).toHaveLength(1); expect(s.assigned[0]).toMatchObject({ state: 'PENDING_STAFF_ACCEPTANCE', staffChanged: true, staff: null });
    await r.svc.accept('nurse-2', SITE, nv.visitId, 'ac2');
    const s2: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s2.assigned[0].staff.firstName).toBe('Hana');
    expect([...r.store.visits.values()].filter((v) => v.status === 'ACCEPTED' || v.status === 'ASSIGNED')).toHaveLength(1);
  });
  it('keeps the original nurse when the replacement is busy, ineligible, or the same person', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    await r.svc.upsertStaff('disp-1', SITE, staffRec('st-3', 'prv-1', { weekly: [] }));
    expect(await code(r.svc.replace('disp-1', SITE, e.visit.visitId, { newStaffId: 'st-3', reason: 'OTHER' }, 'r1'))).toBe('STAFF_NOT_ELIGIBLE');
    expect(await code(r.svc.replace('disp-1', SITE, e.visit.visitId, { newStaffId: 'st-1', reason: 'OTHER' }, 'r2'))).toBe('SAME_STAFF');
    const o = await book(r, { addressRef: 'addr-1', key: 'ko' }); await r.svc.reviewEligibility('disp-1', SITE, o.ack.requestId, { decision: 'ELIGIBLE' }, 'ro');
    await r.svc.assign('disp-1', SITE, o.ack.requestId, { seq: 1, staffId: 'st-2', startsAt: MON(8, 10) }, 'ao');
    expect(await code(r.svc.replace('disp-1', SITE, e.visit.visitId, { newStaffId: 'st-2', reason: 'OTHER' }, 'r3'))).toBe('STAFF_CONFLICT');
    expect(await code(r.svc.replace('disp-1', SITE, e.visit.visitId, { newStaffId: 'st-2', reason: 'NONSENSE' as never }, 'r4'))).toBe('REASON_UNKNOWN');
    expect(await code(r.svc.replace('nurse-1', SITE, e.visit.visitId, { newStaffId: 'st-2', reason: 'OTHER' }, 'r5'))).toBe('FORBIDDEN');
    expect((await r.store.getVisit(SITE.siteId, e.visit.visitId))!.status).toBe('ACCEPTED');
  });
});

describe('V6-L Nursing: lost connectivity, missed and duplicate completion', () => {
  it('moves visits forward only and answers a late replay with the visit as it is now', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r);
    await r.svc.accept('nurse-1', SITE, e.visit.visitId, 'a1'); await r.svc.start('nurse-1', SITE, e.visit.visitId, 's1', MON(8, 2));
    expect((await r.svc.accept('nurse-1', SITE, e.visit.visitId, 'a1')).status).toBe('STARTED'); // same event again
    expect((await r.svc.accept('nurse-1', SITE, e.visit.visitId, 'a2')).status).toBe('STARTED'); // a new key, but the phone was behind
    expect(moveVisit('COMPLETED', 'STARTED')).toMatchObject({ ok: false });
    await r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'c1', startedAt: MON(8, 2), endedAt: MON(8, 35) });
    expect((await r.svc.start('nurse-1', SITE, e.visit.visitId, 's2')).status).toBe('COMPLETED'); // start arrives after completion
    expect((await r.svc.decline('nurse-1', SITE, e.visit.visitId, 'd9')).status).toBe('COMPLETED');
  });
  it('records a completion whose start was lost, with the reported shift, and refuses implausible times', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    expect(await code(r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'bad', startedAt: MON(8), endedAt: MON(15) }))).toBe('SHIFT_INVALID');
    expect(await code(r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: '' }))).toBe('COMPLETION_KEY_REQUIRED');
    const done = await r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'c1', startedAt: MON(8, 3), endedAt: MON(8, 38) });
    expect(done).toMatchObject({ status: 'COMPLETED', consumed: true, shiftMinutes: 35, duplicate: false });
  });
  it('counts a completed visit once: the same key, another key and a retry after refresh all leave one consumption', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true, visits: 3, perWeek: 3 } as never);
    const a = await r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'c1', startedAt: MON(8), endedAt: MON(8, 30) });
    const b = await r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'c1' });
    const c = await r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'c2' });
    expect([a.duplicate, b.duplicate, c.duplicate]).toEqual([false, true, true]);
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.consumedVisits).toBe(1); expect(s.remainingVisits).toBe(2);
    const events = await r.store.listEvents(SITE.siteId, e.ack.requestId);
    expect(events.filter((x) => x.kind === 'COMPLETED')).toHaveLength(1); expect(events.filter((x) => x.kind === 'DUPLICATE_COMPLETION')).toHaveLength(1);
    const rc = await r.svc.reconcileRequest('disp-1', SITE, e.ack.requestId);
    expect(rc.problems).toEqual([]); expect(rc.shiftMinutes).toBe(30);
  });
  it('handles a missed visit by cause: a staff no-show never uses a purchased visit and can be reassigned, a patient no-access follows the terms', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    expect(await code(r.svc.markMissed('nurse-1', SITE, e.visit.visitId, { kind: 'STAFF_NO_SHOW' }, 'm0'))).toBe('FORBIDDEN');
    const m = await r.svc.markMissed('disp-1', SITE, e.visit.visitId, { kind: 'STAFF_NO_SHOW' }, 'm1');
    expect(m).toMatchObject({ status: 'MISSED', consumed: false, endKind: 'STAFF_NO_SHOW' });
    const again = await r.svc.assign('disp-1', SITE, e.ack.requestId, { seq: 1, staffId: 'st-2', startsAt: MON(9), allowOutsidePreferred: false }, 'as2');
    expect(again.seq).toBe(1);
    await r.svc.accept('nurse-2', SITE, again.visitId, 'ac2');
    const n = await r.svc.markMissed('nurse-2', SITE, again.visitId, { kind: 'PATIENT_NO_ACCESS' }, 'm2');
    expect(n).toMatchObject({ status: 'MISSED', consumed: true });
    expect(await code(r.svc.assign('disp-1', SITE, e.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(10) }, 'as3'))).toBe('REQUEST_CLOSED');
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.consumedVisits).toBe(1); expect(s.remainingVisits).toBe(0);
    r.backend.providers[0]!.noShowConsumesVisit = false;
  });
  it('makes a patient no-access free when the provider terms say so', async () => {
    const r = buildNursing(); await staffUp(r); r.backend.providers[0]!.noShowConsumesVisit = false;
    const e = await eligible(r, { accept: true });
    const m = await r.svc.markMissed('nurse-1', SITE, e.visit.visitId, { kind: 'PATIENT_NO_ACCESS' }, 'm1');
    expect(m.consumed).toBe(false);
  });
});

describe('V6-L Nursing: reschedule, cancel, feedback', () => {
  it('moves a visit outside the cancellation window, frees the nurse and asks dispatch to assign again; inside the window it is refused', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    const out: any = await r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'RESCHEDULE_VISIT', visitId: e.visit.visitId, preferredFrom: MON(9, 0, 5), preferredTo: MON(13, 0, 5) });
    expect(out.assigned[0].state).toBe('CANCELLED'); expect(out.requested.preferredFrom).toBe(MON(9, 0, 5)); expect(out.consumedVisits).toBe(0);
    const re = await r.svc.assign('disp-1', SITE, e.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(9, 0, 5) }, 'as2');
    await r.svc.accept('nurse-1', SITE, re.visitId, 'ac2');
    r.clock.advance(30 * 3_600_000 + 60_000); // now inside 24h of the new visit
    expect(await code(r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'RESCHEDULE_VISIT', visitId: re.visitId, preferredFrom: MON(9, 0, 7), preferredTo: MON(13, 0, 7) }))).toBe('RESCHEDULE_TOO_LATE');
  });
  it('treats a late cancel of an accepted visit as used under the published terms and an early cancel as free', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    r.clock.advance(20 * 3_600_000); // 12h before the visit
    const out: any = await r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'CANCEL_VISIT', visitId: e.visit.visitId });
    expect(out.assigned[0].state).toBe('CANCELLED'); expect(out.consumedVisits).toBe(1);
    const r2 = buildNursing(); await staffUp(r2);
    const e2 = await eligible(r2, { accept: true });
    const out2: any = await r2.svc.fulfillment(e2.ctx(), { requestId: e2.ack.requestId, step: 'CANCEL_VISIT', visitId: e2.visit.visitId });
    expect(out2.consumedVisits).toBe(0);
    expect(await code(r2.svc.fulfillment(e2.ctx(), { requestId: e2.ack.requestId, step: 'NOPE' as never, visitId: e2.visit.visitId }))).toBe('STEP_UNKNOWN');
  });
  it('takes feedback once per completed visit with a score and closed tags only', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    expect(await code(r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'FEEDBACK', visitId: e.visit.visitId, score: 5 }))).toBe('VISIT_NOT_COMPLETED');
    await r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'c1', startedAt: MON(8), endedAt: MON(8, 30) });
    expect(await code(r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'FEEDBACK', visitId: e.visit.visitId, score: 9 }))).toBe('SCORE_INVALID');
    expect(await code(r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'FEEDBACK', visitId: e.visit.visitId, score: 5, tags: ['my address is'] }))).toBe('TAG_UNKNOWN');
    await r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'FEEDBACK', visitId: e.visit.visitId, score: 5, tags: ['ON_TIME', 'RESPECTFUL'] });
    await r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'FEEDBACK', visitId: e.visit.visitId, score: 5, tags: ['ON_TIME', 'RESPECTFUL'] }); // replay
    expect(await code(r.svc.fulfillment(e.ctx(), { requestId: e.ack.requestId, step: 'FEEDBACK', visitId: e.visit.visitId, score: 1 }))).toBe('FEEDBACK_ALREADY_GIVEN');
    expect((await r.store.listEvents(SITE.siteId, e.ack.requestId)).filter((x) => x.kind === 'FEEDBACK')).toHaveLength(1);
  });
});

describe('V6-L Nursing: payment, package and shift reconciliation', () => {
  async function paidPackage(r: Rig) {
    const e = await eligible(r, { ref: pkgRef(), accept: true });
    expect((await r.svc.confirm(e.ctx(), { requestId: e.ack.requestId })).state).toBe('CONFIRMED');
    const pay = await r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId });
    await r.svc.onPaymentEvent({ siteId: SITE.siteId, requestId: e.ack.requestId, eventId: 'ev-paid', seq: 1, to: 'PAID', amountMinor: 170_000 });
    return { e, pay };
  }
  it('opens payment only after the schedule is confirmed, one checkout per attempt', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true });
    expect(await code(r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId }))).toBe('NOT_PAYABLE_YET');
    await r.svc.confirm(e.ctx(), { requestId: e.ack.requestId });
    const p1 = await r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId });
    const p2 = await r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId });
    expect(p2.reference).toBe(p1.reference); expect([...r.backend.charges.keys()]).toHaveLength(1);
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.payment).toBe('PENDING'); expect(s.paymentInfo).toMatchObject({ due: true, totalMinor: 40_000, paidMinor: 0 }); expect(s.actions).toContain('PAY');
  });
  it('keeps payment pending, paid and failed apart, ignores duplicate and out-of-order callbacks, and opens a new attempt after a failure', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true }); await r.svc.confirm(e.ctx(), { requestId: e.ack.requestId });
    const p1 = await r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId });
    expect((await r.svc.onPaymentEvent({ siteId: SITE.siteId, requestId: e.ack.requestId, eventId: 'f1', seq: 1, to: 'FAILED' })).outcome).toBe('APPLIED');
    expect((await r.svc.onPaymentEvent({ siteId: SITE.siteId, requestId: e.ack.requestId, eventId: 'f1', seq: 1, to: 'FAILED' })).outcome).toBe('DUPLICATE');
    const p2 = await r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId });
    expect(p2.reference).not.toBe(p1.reference);
    expect((await r.svc.onPaymentEvent({ siteId: SITE.siteId, requestId: e.ack.requestId, eventId: 'p1', seq: 3, to: 'PAID', amountMinor: 40_000 })).outcome).toBe('APPLIED');
    expect((await r.svc.onPaymentEvent({ siteId: SITE.siteId, requestId: e.ack.requestId, eventId: 'old', seq: 1, to: 'FAILED' })).outcome).toBe('STALE');
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.payment).toBe('PAID'); expect(s.paymentInfo.paidMinor).toBe(40_000); expect(await code(r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId }))).toBe('NO_PAYMENT_DUE');
  });
  it('reads a captured charge by polling when the callback is missed, once', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true }); await r.svc.confirm(e.ctx(), { requestId: e.ack.requestId });
    const p = await r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId });
    r.backend.charges.get(p.reference)!.state = 'CAPTURED';
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.payment).toBe('PAID'); expect((await r.svc.status(e.ctx(), e.ack.requestId) as any).paymentInfo.paidMinor).toBe(40_000);
  });
  it('reconciles a package: two completed visits, the rest cancelled, the unused part refunded exactly once', async () => {
    const r = buildNursing(); await staffUp(r);
    const { e } = await paidPackage(r);
    expect(visitValue(170_000, 5, 1)).toBe(34_000);
    const v2 = await r.svc.assign('disp-1', SITE, e.ack.requestId, { seq: 2, staffId: 'st-1', startsAt: MON(8, 0, 6) }, 'as2'); await r.svc.accept('nurse-1', SITE, v2.visitId, 'ac2');
    await r.svc.complete('nurse-1', SITE, e.visit.visitId, { completionKey: 'c1', startedAt: MON(8), endedAt: MON(8, 30) });
    await r.svc.complete('nurse-1', SITE, v2.visitId, { completionKey: 'c2', startedAt: MON(8, 0, 6), endedAt: MON(8, 40, 6) });
    const mid = await r.svc.reconcileRequest('disp-1', SITE, e.ack.requestId);
    expect(mid).toMatchObject({ consumed: 2, remaining: 3, valueConsumedMinor: 68_000, refundDueMinor: 0, shiftMinutes: 70, problems: [] });
    const out: any = await r.svc.cancel(e.ctx(), { requestId: e.ack.requestId, reason: 'done' });
    expect(out.request).toBe('CANCELLED'); expect(out.payment).toBe('REFUNDED'); expect(out.paymentInfo).toMatchObject({ paidMinor: 170_000, refundedMinor: 102_000 });
    await r.svc.cancel(e.ctx(), { requestId: e.ack.requestId });
    await r.svc.onPaymentEvent({ siteId: SITE.siteId, requestId: e.ack.requestId, eventId: 'ev-paid', seq: 1, to: 'PAID', amountMinor: 170_000 });
    expect(r.backend.refundCalls).toBe(1);
    const fin = await r.svc.reconcileRequest('disp-1', SITE, e.ack.requestId);
    expect(fin).toMatchObject({ paidMinor: 170_000, refundedMinor: 102_000, valueConsumedMinor: 68_000, netHeldMinor: 68_000, refundDueMinor: 0, problems: [] });
    expect(out.remainingVisits).toBe(0);
  });
  it('refunds a payment that arrives after the request was cancelled, exactly once', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r, { accept: true }); await r.svc.confirm(e.ctx(), { requestId: e.ack.requestId });
    await r.svc.paymentReference(e.ctx(), { requestId: e.ack.requestId });
    await r.svc.cancel(e.ctx(), { requestId: e.ack.requestId });
    const ev = { siteId: SITE.siteId, requestId: e.ack.requestId, eventId: 'late', seq: 1, to: 'PAID' as const, amountMinor: 40_000 };
    await r.svc.onPaymentEvent(ev); await r.svc.onPaymentEvent(ev);
    const s: any = await r.svc.status(e.ctx(), e.ack.requestId);
    expect(s.paymentInfo).toMatchObject({ paidMinor: 40_000, refundedMinor: 40_000 }); expect(r.backend.refundCalls).toBe(1);
  });
  it('flags reconciliation problems instead of hiding them', () => {
    const base = { visitsTotal: 2, totalMinor: 100, paidMinor: 100, refundedMinor: 0, closed: true };
    const v = (seq: number, over: object = {}) => ({ visitId: `v${seq}`, seq, status: 'COMPLETED' as const, consumed: true, shiftMinutes: 30, completionKey: `c${seq}`, staffId: 's', startsAt: `2027-01-0${seq}T08:00:00Z`, ...over });
    expect(reconcile({ ...base, visits: [v(1), v(1, { visitId: 'v1b', completionKey: 'c9' })] }).problems).toEqual(expect.arrayContaining(['DUPLICATE_CONSUMPTION:1']));
    expect(reconcile({ ...base, visits: [v(1, { shiftMinutes: null })] }).problems).toContain('SHIFT_MISSING:1');
    expect(reconcile({ ...base, visits: [v(1, { consumed: false })] }).problems).toContain('COMPLETED_NOT_CONSUMED:1');
    expect(reconcile({ ...base, refundedMinor: 200, visits: [] }).problems).toContain('REFUNDED_EXCEEDS_PAID');
    expect(reconcile({ ...base, paidMinor: 10, visits: [v(1), v(2)] }).problems).toContain('UNDERPAID_FOR_CONSUMED');
    expect(reconcile({ ...base, visits: [v(1), v(2, { completionKey: 'c1' })] }).problems).toContain('DUPLICATE_COMPLETION_KEY');
  });
  it('expires a request nobody accepted within the window, once', async () => {
    const r = buildNursing(); await staffUp(r);
    const b = await book(r, { addressRef: 'addr-1' });
    const o = await book(r, { key: 'o2' });
    r.clock.advance(49 * 3_600_000);
    expect(((await r.svc.status(b.ctx(), b.ack.requestId)) as any).request).toBe('EXPIRED');
    expect(((await r.svc.status(b.ctx(), b.ack.requestId)) as any).request).toBe('EXPIRED');
    expect(await code(r.svc.cancel(b.ctx(), { requestId: b.ack.requestId }))).toBe('REQUEST_CLOSED');
    expect((await r.svc.reconcileOpen()).changed).toBeGreaterThanOrEqual(1);
    void o;
  });
});

describe('V6-L Nursing: idempotent replay and guest claim', () => {
  it('replays a request by key to one record, and refuses the key with a different quote', async () => {
    const r = buildNursing();
    const a = await book(r, { key: 'same' }); const b = await book(r, { key: 'same' }).catch((e: Error) => e);
    expect(b instanceof NursingSiteError ? b.code : 'OK').toBe('IDEMPOTENCY_MISMATCH');
    const again = await r.svc.request(a.ctx({ idempotencyKey: 'same' } as never), { quoteId: a.quote.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } });
    expect(again.requestId).toBe(a.ack.requestId); expect(r.store.requests.size).toBe(1);
  });
  it('lets a guest follow their request by session only, and claims it to an account only with the matching verified phone', async () => {
    const r = buildNursing(); await staffUp(r);
    const g = await book(r, { guest: 'g1' });
    expect(await r.svc.status(g.ctx({ guest: 'g2' } as never), g.ack.requestId)).toBeNull();
    expect(await code(r.svc.claimGuest({ siteId: SITE.siteId, organizationId: SITE.organizationId, requestId: g.ack.requestId, claimant: { sub: 'sub-new', verifiedPhone: '+201999999999', phoneVerified: true } }))).toBe('CLAIM_NOT_VERIFIED');
    expect(await code(r.svc.claimGuest({ siteId: SITE.siteId, organizationId: SITE.organizationId, requestId: g.ack.requestId, claimant: { sub: 'sub-new', verifiedPhone: '+201000000001', phoneVerified: false } }))).toBe('CLAIM_NOT_VERIFIED');
    expect((await r.svc.claimGuest({ siteId: SITE.siteId, organizationId: SITE.organizationId, requestId: g.ack.requestId, claimant: { sub: 'sub-new', verifiedPhone: '+201000000001', phoneVerified: true } })).claimed).toBe(1);
    expect(await r.svc.status(g.ctx(), g.ack.requestId)).toBeNull();
    expect(((await r.svc.status(r.ctx({ sub: 'sub-new' }), g.ack.requestId)) as any).requested.requesterKind).toBe('SELF');
  });
  it('records direct attribution with no commission', async () => {
    const r = buildNursing(); const b = await book(r);
    const rec = (await r.store.getRequest(SITE.siteId, b.ack.requestId))!;
    expect(rec.channel).toBe('DIRECT_SUBDOMAIN'); expect(rec.commercialSource).toBe(DIRECT_SOURCE);
  });
});

describe('V6-L Nursing: cross-tenant and cross-branch isolation', () => {
  it('keeps another organisation out of requests, quotes, providers, staff and visits', async () => {
    const r = buildNursing(); await staffUp(r);
    r.backend.providers.push(provider({ providerId: 'prv-2' }, 'org-n2'));
    r.staffAuth.map.set('disp-2', { roles: new Set(['DISPATCHER']), staffId: null, branchIds: null, orgId: 'org-n2' });
    const e = await eligible(r, { accept: true });
    expect(await r.svc.status(r.ctx({ site: SITE_B }), e.ack.requestId)).toBeNull();
    expect(await code(r.svc.quote(r.ctx({ site: SITE_B }), { serviceRefs: [svcRef('prv-1')], district: 'nasr-city' }))).toBe('SERVICE_NOT_FOUND');
    const qb = await r.svc.quote(r.ctx({ site: SITE_B }), { serviceRefs: [svcRef('prv-2')], district: 'nasr-city' });
    expect(await code(r.svc.request(r.ctx({ site: SITE }), { quoteId: qb.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } }))).toBe('NO_ERROR_PLACEHOLDER'.replace('NO_ERROR_PLACEHOLDER', 'IDEMPOTENCY_KEY_REQUIRED'));
    expect(await code(r.svc.request(r.ctx({ site: SITE, idempotencyKey: 'x' }), { quoteId: qb.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } }))).toBe('QUOTE_NOT_FOUND');
    expect(await code(r.svc.dispatchQueue('disp-1', SITE_B))).toBe('FORBIDDEN');
    expect(await code(r.svc.reviewEligibility('disp-2', SITE_B, e.ack.requestId, { decision: 'ELIGIBLE' }, 'x'))).toBe('REQUEST_NOT_FOUND');
    expect(await code(r.svc.assign('disp-2', SITE_B, e.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(9) }, 'x'))).toBe('REQUEST_NOT_FOUND');
    expect(await code(r.svc.upsertStaff('disp-2', SITE_B, staffRec('st-x', 'prv-1')))).toBe('PROVIDER_NOT_FOUND');
    expect(await code(r.svc.accept('nurse-1', SITE_B, e.visit.visitId, 'z'))).toBe('FORBIDDEN');
    expect((await r.svc.dispatchQueue('disp-2', SITE_B))).toEqual([]);
  });
  it('keeps a branch site to its own branch providers and its own staff roles', async () => {
    const r = buildNursing(); await staffUp(r);
    r.backend.providers.push(provider({ providerId: 'prv-giza', coverageDistricts: ['giza'] }, 'org-n1', 'br-giza'));
    r.staffAuth.map.set('disp-giza', { roles: new Set(['DISPATCHER']), staffId: null, branchIds: ['br-giza'] });
    r.staffAuth.map.set('disp-dokki', { roles: new Set(['DISPATCHER']), staffId: null, branchIds: ['br-dokki'] });
    const c: any = await r.svc.catalog(r.ctx({ site: BRANCH_SITE }), {});
    expect(c.items.every((i: any) => i.provider.ref === 'prv-giza')).toBe(true);
    expect(await code(r.svc.quote(r.ctx({ site: BRANCH_SITE }), { serviceRefs: [svcRef('prv-1')], district: 'nasr-city' }))).toBe('SERVICE_NOT_FOUND');
    expect(await code(r.svc.dispatchQueue('disp-dokki', BRANCH_SITE))).toBe('FORBIDDEN');
    expect(Array.isArray(await r.svc.dispatchQueue('disp-giza', BRANCH_SITE))).toBe(true);
    const e = await eligible(r);
    expect(await r.svc.status(r.ctx({ site: BRANCH_SITE }), e.ack.requestId)).toBeNull();
  });
  it('refuses a site that is not serving and a site with no nursing service behind it', async () => {
    const r = buildNursing(); await staffUp(r);
    const q = await r.svc.quote(r.ctx(), { serviceRefs: [svcRef()], district: 'nasr-city' });
    r.served.delete(SITE.siteId);
    expect(await code(r.svc.request(r.ctx({ idempotencyKey: 'k' }), { quoteId: q.quoteId, payload: { consent: true, careNeed: 'INJECTION', ...WINDOW } }))).toBe('SITE_NOT_SERVING');
    r.served.add(SITE_B.siteId);
    expect(await code(r.svc.catalog(r.ctx({ site: SITE_B }), {}))).toBe('NURSING_NOT_CONNECTED');
    expect(parseRef('svc:a:b:c')).toBeNull();
  });
  it('denies every staff operation to an account without a role', async () => {
    const r = buildNursing(); await staffUp(r);
    const e = await eligible(r);
    for (const op of [
      () => r.svc.dispatchQueue('nobody', SITE), () => r.svc.reviewEligibility('nobody', SITE, e.ack.requestId, { decision: 'ELIGIBLE' }, 'x'), () => r.svc.assign('nobody', SITE, e.ack.requestId, { seq: 1, staffId: 'st-1', startsAt: MON(9) }, 'x'),
      () => r.svc.accept('nobody', SITE, e.visit.visitId, 'x'), () => r.svc.replace('nobody', SITE, e.visit.visitId, { newStaffId: 'st-2', reason: 'OTHER' }, 'x'), () => r.svc.upsertStaff('nobody', SITE, staffRec('s', 'prv-1')),
      () => r.svc.reconcileRequest('nobody', SITE, e.ack.requestId), () => r.svc.markMissed('nobody', SITE, e.visit.visitId, { kind: 'PATIENT_NO_ACCESS' }, 'x'),
    ]) expect(await code(op())).toBe('FORBIDDEN');
  });
  it('rejects pure helpers on bad input', () => {
    expect(parseRef('svc:prv-1:inj')).toEqual({ kind: 'SERVICE', providerId: 'prv-1', typeId: 'inj' });
    expect(parseRef('x:a:b')).toBeNull();
  });
});
