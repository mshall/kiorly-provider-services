/** V6-B03: staff worklist over the real Clinic and Dental services with their synthetic backends. The patient side is read through the same AdapterGateway the public journey uses. */
import type { Quote, RequestAck, StaffRequestRow, StatusView } from '../provider-sites/provider-sites-public';
import { refOf } from '../provider-site-clinic/clinic-site-core';
import { SITE_A, SITE_B, at, build as clinicBuild, guest, slot } from '../provider-site-clinic/clinic-site.testkit';
import { encodeSlotRef } from '../provider-site-dental/dental-site-core';
import { SITE_A as DENTAL_A, T0 as DENTAL_T0, at as dentalAt, build as dentalBuild } from '../provider-site-dental/dental-site.testkit';
import { STALE_MS, PrismaActionLedger, type ActionLedger } from './ledger';
import { SiteWorklistService, type WorklistDeps, type WorklistSite, type WorklistSource } from './worklist.service';

const contact = { name: 'Test Patient', phone: '+201000000001' };
const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'OK'; } catch (e) { return (e as { code?: string }).code ?? 'UNKNOWN'; } };

/** The primary key of KvState, in memory, so the real ledger class is what is tested. */
function fakeDb(now: () => Date) {
  const rows = new Map<string, { key: string; value: any; updatedAt: Date }>();
  return {
    rows,
    kvState: {
      create: async ({ data }: any) => { if (rows.has(data.key)) throw Object.assign(new Error('unique'), { code: 'P2002' }); rows.set(data.key, { ...data, updatedAt: now() }); },
      findUnique: async ({ where }: any) => rows.get(where.key) ?? null,
      update: async ({ where, data }: any) => { rows.set(where.key, { ...rows.get(where.key)!, ...data, updatedAt: now() }); },
      deleteMany: async ({ where }: any) => { const r = rows.get(where.key); if (r && (!where.updatedAt || r.updatedAt <= where.updatedAt.lte)) rows.delete(where.key); },
    },
  };
}

/** sub -> the `org|branch` scopes it may work in. Branch null is written `org|`. */
const GRANTS: Record<string, string[]> = { 'staff-a': ['org-a|'], 'staff-b': ['org-b|'], 'branch-only': ['org-a|branch-2'], 'staff-a2': ['org-a|'] };

function setup() {
  const c = clinicBuild(); const d = dentalBuild();
  for (const p of c.backend.providers) c.backend.slotsBy.set(`${p.providerId}|t1`, [slot(10), slot(11), slot(12)]);
  const audit: Array<{ siteId: string; actor: string; detail: Record<string, unknown> }> = [];
  let now = new Date('2026-12-21T08:00:00Z');
  const db = fakeDb(() => now);
  const ledger: ActionLedger = new PrismaActionLedger(db as never, () => now);
  const sites: WorklistSite[] = [SITE_A, SITE_B].map((s) => ({ siteId: s.siteId, organizationId: s.organizationId, branchId: s.branchId }));
  const source = (s: { staffList: WorklistSource['list']; staffGet: NonNullable<WorklistSource['get']>; staffAct: (a: string, b: string, c: string, d: any) => Promise<void> }): WorklistSource => ({ list: (a, b, n) => s.staffList(a, b, n), get: (a, b, i) => s.staffGet(a, b, i), act: (a, b, i, x) => s.staffAct(a, b, i, x) });
  const deps: WorklistDeps = {
    sitesOf: async (org) => sites.filter((s) => s.organizationId === org),
    site: async (id) => sites.find((s) => s.siteId === id) ?? null,
    mayWork: async (sub, org, branch) => (GRANTS[sub] ?? []).includes(`${org}|${branch ?? ''}`),
    sources: { CLINIC: source(c.svc), DENTAL: source(d.svc), LAB: { list: async () => [] } },
    ledger, audit: async (siteId, actor, detail) => { audit.push({ siteId, actor, detail }); },
  };
  const svc = new SiteWorklistService(deps);
  const reserve = async (scope = SITE_A, when = at(10), idem = 'patient-key-1') => {
    const service = refOf({ kind: 'SERVICE', providerId: scope === SITE_B ? 'pb' : 'p1', typeId: 't1' });
    const slotRef = refOf({ kind: 'SLOT', providerId: scope === SITE_B ? 'pb' : 'p1', typeId: 't1', startsAt: when });
    const q = await c.call<Quote>(scope, 'QUOTE', guest(), { serviceRefs: [service], resourceRef: slotRef });
    return c.call<RequestAck>(scope, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { consent: true } }, idem);
  };
  const patient = async (id: string, scope = SITE_A) => (await c.call<StatusView>(scope, 'STATUS', guest(), { requestId: id })).request;
  const act = (sub: string, requestId: string, action: string, key = `staff-key-${action}`, o: { product?: string; siteId?: string } = {}) => svc.act(sub, { product: o.product ?? 'CLINIC', siteId: o.siteId ?? SITE_A.siteId, requestId, action, idempotencyKey: key });
  return { c, d, svc, deps, audit, db, ledger, sites, reserve, patient, act, setNow: (t: Date) => { now = t; c.setNow(t); } };
}

describe('V6-B03 worklist: what staff see', () => {
  it('lists the request with its requestId and correlation id and no patient data', async () => {
    const t = setup(); const ack = await t.reserve();
    const r = await t.svc.list('staff-a', { organizationId: 'org-a' });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ product: 'CLINIC', requestId: ack.requestId, correlationId: ack.correlationId, request: 'RECEIVED', actions: ['START_REVIEW', 'CONFIRM', 'DECLINE'] });
    expect(JSON.stringify(r)).not.toContain(contact.phone);
    expect(JSON.stringify(r)).not.toContain(contact.name);
    expect(r.products.find((p) => p.product === 'NURSING')?.support).toBe('NOT_AVAILABLE');
    expect(r.products.find((p) => p.product === 'LAB')?.support).toBe('VIEW_ONLY');
    expect((await t.svc.list('staff-a', { organizationId: 'org-a', product: 'dental' })).items).toEqual([]);
  });
  it('refuses strangers, other tenants and branch-only staff of an organisation-wide site', async () => {
    const t = setup(); await t.reserve();
    for (const sub of ['nobody', 'staff-b', 'branch-only']) expect(await code(t.svc.list(sub, { organizationId: 'org-a' }))).toBe('FORBIDDEN');
    expect(await code(t.svc.list('staff-a', { organizationId: 'org-zz' }))).toBe('FORBIDDEN');
    expect(await code(t.svc.list('staff-a', { organizationId: "org-a' or 1=1" }))).toBe('INPUT_INVALID');
    expect(await code(t.svc.list('staff-a', { organizationId: 'org-a', product: 'SPA' }))).toBe('INPUT_INVALID');
    expect((await t.svc.list('staff-b', { organizationId: 'org-b' })).items).toEqual([]);
  });
});

describe('V6-B03 worklist: actions move the patient status', () => {
  it('start review then confirm: the patient sees each state', async () => {
    const t = setup(); const ack = await t.reserve();
    expect((await t.act('staff-a', ack.requestId, 'START_REVIEW')).item.request).toBe('UNDER_REVIEW');
    expect(await t.patient(ack.requestId)).toBe('UNDER_REVIEW');
    const done = await t.act('staff-a', ack.requestId, 'CONFIRM');
    // The booking system asks the Clinic first: still under review until the Clinic says yes.
    expect(done.item).toMatchObject({ request: 'UNDER_REVIEW', actions: [], note: 'AWAITING_CLINIC' });
    const booking = [...t.c.backend.bookings.values()][0]!;
    t.c.backend.clinicConfirm(booking.bookingId);
    expect(await t.patient(ack.requestId)).toBe('CONFIRMED');
    expect((await t.svc.list('staff-a', { organizationId: 'org-a' })).items[0]).toMatchObject({ request: 'CONFIRMED', actions: [], note: 'CANCEL_IN_CLINIC' });
  });
  it('decline releases the slot and the patient sees DECLINED, not cancelled', async () => {
    const t = setup(); const ack = await t.reserve();
    expect((await t.act('staff-a', ack.requestId, 'DECLINE')).item).toMatchObject({ request: 'DECLINED', actions: [] });
    expect(await t.patient(ack.requestId)).toBe('DECLINED');
    expect(t.c.backend.calendar.size).toBe(0);
  });
  it('a lapsed hold is EXPIRED for staff and patient and nothing can be done to it', async () => {
    const t = setup(); const ack = await t.reserve();
    t.setNow(new Date('2026-12-21T09:00:00Z'));
    expect((await t.svc.list('staff-a', { organizationId: 'org-a' })).items[0]).toMatchObject({ request: 'EXPIRED', actions: [] });
    expect(await code(t.act('staff-a', ack.requestId, 'CONFIRM'))).toBe('INVALID_TRANSITION');
    expect(await t.patient(ack.requestId)).toBe('EXPIRED');
  });
  it('a cancellation by the patient closes it for staff', async () => {
    const t = setup(); const ack = await t.reserve();
    await t.c.call(SITE_A, 'CANCEL', guest(), { requestId: ack.requestId }, 'patient-cancel-1');
    expect(await code(t.act('staff-a', ack.requestId, 'CONFIRM'))).toBe('INVALID_TRANSITION');
    expect((await t.svc.list('staff-a', { organizationId: 'org-a' })).items[0]!.request).toBe('CANCELLED');
  });
  it('refuses invalid transitions and unknown actions', async () => {
    const t = setup(); const ack = await t.reserve();
    await t.act('staff-a', ack.requestId, 'DECLINE');
    for (const [i, a] of ['START_REVIEW', 'CONFIRM', 'DECLINE', 'CANCEL'].entries()) expect(await code(t.act('staff-a', ack.requestId, a, `another-key-${i}`))).toBe('INVALID_TRANSITION');
    for (const a of ['EXPIRE', 'RECEIVED', 'confirm', '']) expect(await code(t.act('staff-a', ack.requestId, a, 'another-key-x'))).toBe('INPUT_INVALID');
    expect(await code(t.act('staff-a', ack.requestId, 'CONFIRM', 'short'))).toBe('INPUT_INVALID');
  });
});

describe('V6-B03 worklist: scope', () => {
  it('a request outside the caller scope looks like it does not exist, and nothing is written', async () => {
    const t = setup(); const ack = await t.reserve();
    for (const sub of ['nobody', 'staff-b', 'branch-only']) expect(await code(t.act(sub, ack.requestId, 'DECLINE'))).toBe('REQUEST_NOT_FOUND');
    // Right member, wrong site, wrong product, wrong id.
    expect(await code(t.act('staff-b', ack.requestId, 'DECLINE', 'k-wrong-site', { siteId: SITE_B.siteId }))).toBe('REQUEST_NOT_FOUND');
    expect(await code(t.act('staff-a', ack.requestId, 'DECLINE', 'k-wrong-prod', { product: 'DENTAL' }))).toBe('REQUEST_NOT_FOUND');
    expect(await code(t.act('staff-a', ack.requestId, 'DECLINE', 'k-nursing-xx', { product: 'NURSING' }))).toBe('REQUEST_NOT_FOUND');
    expect(await code(t.act('staff-a', ack.requestId, 'DECLINE', 'k-lab-view-x', { product: 'LAB' }))).toBe('REQUEST_NOT_FOUND');
    expect(await code(t.act('staff-a', 'csr_unknown', 'DECLINE', 'k-unknown-xx'))).toBe('REQUEST_NOT_FOUND');
    expect(t.audit).toEqual([]); expect([...t.db.rows.keys()]).toEqual([]);
    expect(await t.patient(ack.requestId)).toBe('RECEIVED');
  });
  it('a right that was taken away is gone on the next call', async () => {
    const t = setup(); const ack = await t.reserve();
    await t.svc.list('staff-a2', { organizationId: 'org-a' });
    const saved = GRANTS['staff-a2']!; GRANTS['staff-a2'] = [];
    try { expect(await code(t.act('staff-a2', ack.requestId, 'CONFIRM'))).toBe('REQUEST_NOT_FOUND'); } finally { GRANTS['staff-a2'] = saved; }
  });
});

describe('V6-B03 worklist: idempotency, concurrency and audit', () => {
  it('the same key repeats the answer without acting twice; a reused key is refused', async () => {
    const t = setup(); const ack = await t.reserve();
    const first = await t.act('staff-a', ack.requestId, 'DECLINE', 'same-key-0001');
    const again = await t.act('staff-a', ack.requestId, 'DECLINE', 'same-key-0001');
    expect([first.replayed, again.replayed, again.item.request]).toEqual([false, true, 'DECLINED']);
    expect(t.audit.filter((a) => a.detail.outcome === 'APPLIED')).toHaveLength(1);
    expect(await code(t.act('staff-a', ack.requestId, 'CONFIRM', 'same-key-0001'))).toBe('IDEMPOTENCY_MISMATCH');
  });
  it('two staff at once: one acts, the other is told', async () => {
    const t = setup(); const ack = await t.reserve();
    const r = await Promise.allSettled([t.act('staff-a', ack.requestId, 'CONFIRM', 'race-key-one'), t.act('staff-a2', ack.requestId, 'DECLINE', 'race-key-two')]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(['IN_PROGRESS', 'INVALID_TRANSITION']).toContain((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.code);
    expect([...t.db.rows.keys()].filter((k) => k.startsWith('site-worklist:lock:'))).toEqual([]);
  });
  it('a crashed call does not block for ever, and a failed one may be retried with the same key', async () => {
    const t = setup(); const ack = await t.reserve();
    expect(await t.ledger.lock('org-a', `CLINIC|site-a|${ack.requestId}`)).toBe(true);
    expect(await code(t.act('staff-a', ack.requestId, 'DECLINE', 'retry-key-001'))).toBe('IN_PROGRESS');
    t.setNow(new Date(Date.parse('2026-12-21T08:00:00Z') + STALE_MS + 1000));
    expect((await t.act('staff-a', ack.requestId, 'DECLINE', 'retry-key-001')).item.request).toBe('DECLINED');
  });
  it('audits who did what with ids and states only, and refuses to act when the audit cannot be written', async () => {
    const t = setup(); const ack = await t.reserve();
    await t.act('staff-a', ack.requestId, 'START_REVIEW');
    expect(t.audit.map((a) => [a.actor, a.detail.outcome])).toEqual([['staff-a', 'ATTEMPT'], ['staff-a', 'APPLIED']]);
    expect(t.audit[1]!.detail).toMatchObject({ requestId: ack.requestId, correlationId: ack.correlationId, from: 'RECEIVED', to: 'UNDER_REVIEW', action: 'START_REVIEW' });
    expect(JSON.stringify(t.audit)).not.toContain(contact.phone);
    t.deps.audit = async () => { throw new Error('audit store down'); };
    await expect(t.act('staff-a', ack.requestId, 'DECLINE')).rejects.toThrow('audit store down');
    expect(await t.patient(ack.requestId)).toBe('UNDER_REVIEW');
  });
});

describe('V6-B03 worklist: Dental', () => {
  const book = async (t: ReturnType<typeof setup>, serviceRef: string) => {
    const resourceRef = encodeSlotRef({ branchId: 'b1', serviceRef, clinicianId: 'a-d1', start: dentalAt(1, '10:00') });
    const q = await t.d.call<Quote>(DENTAL_A, 'QUOTE', guest(), { serviceRefs: [serviceRef], resourceRef });
    return t.d.call<RequestAck>(DENTAL_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, `dental-${serviceRef}`);
  };
  const patient = async (t: ReturnType<typeof setup>, id: string) => (await t.d.call<StatusView>(DENTAL_A, 'STATUS', guest(), { requestId: id })).request;
  const dental = (t: ReturnType<typeof setup>) => {
    // Both testkits use site ids of their own; put the dental site in the registry under its organisation.
    if (!t.sites.some((s) => s.siteId === DENTAL_A.siteId && s.organizationId === DENTAL_A.organizationId)) t.sites.push({ siteId: DENTAL_A.siteId, organizationId: DENTAL_A.organizationId, branchId: null });
    t.d.setNow(DENTAL_T0);
    return (id: string, action: string, key = `dental-staff-${action}`) => t.act('staff-a', id, action, key, { product: 'DENTAL', siteId: DENTAL_A.siteId });
  };
  it('confirms in the practice calendar, then can cancel', async () => {
    const t = setup(); const act = dental(t); const ack = await book(t, 'svc-consult');
    const row = (await t.svc.list('staff-a', { organizationId: 'org-a', product: 'DENTAL' })).items.find((r: StaffRequestRow) => r.requestId === ack.requestId)!;
    expect(row.correlationId).toBe(ack.correlationId);
    expect(row.actions).toContain('CONFIRM');
    expect((await act(ack.requestId, 'CONFIRM')).item).toMatchObject({ request: 'CONFIRMED', actions: ['CANCEL'] });
    expect(await patient(t, ack.requestId)).toBe('CONFIRMED');
    expect((await act(ack.requestId, 'CANCEL')).item.request).toBe('CANCELLED');
    expect(await patient(t, ack.requestId)).toBe('CANCELLED');
    expect([...t.d.backend.bookings.values()].every((b) => b.state === 'CANCELLED')).toBe(true);
  });
  it('an urgent request can be reviewed or declined, never confirmed without a time', async () => {
    const t = setup(); const act = dental(t);
    const q = await t.d.call<Quote>(DENTAL_A, 'QUOTE', guest(), { serviceRefs: ['svc-urgent'], resourceRef: 'branch:b1' });
    const ack = await t.d.call<RequestAck>(DENTAL_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'dental-urgent-1');
    expect(await code(act(ack.requestId, 'CONFIRM'))).toBe('INVALID_TRANSITION');
    expect((await act(ack.requestId, 'START_REVIEW')).item.request).toBe('UNDER_REVIEW');
    expect((await act(ack.requestId, 'DECLINE')).item.request).toBe('DECLINED');
    expect(await patient(t, ack.requestId)).toBe('DECLINED');
  });
});
