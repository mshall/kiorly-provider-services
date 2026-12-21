import { createCtx, TestCtx } from './harness';
import { PrismaRadiologySiteStore } from '../src/provider-site-radiology/prisma-store';
import { buildWorld, DAY, PDF } from '../src/provider-site-radiology/radiology-site.testkit';
import type { RequestRecord } from '../src/provider-site-radiology/radiology-site.ports';

/** V6-I radiology provider-site adapter on a real database. Synthetic fixtures only (fictional centres and people). */
describe('provider site radiology (real database)', () => {
  let c: TestCtx; let store: PrismaRadiologySiteStore;
  beforeAll(async () => { c = await createCtx(); store = new PrismaRadiologySiteStore(c.prisma as never); });
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { await c.prisma.radiologySiteRecord.deleteMany({}); await c.prisma.radiologySiteCentre.deleteMany({}); });
  const WIN = { serviceRef: 'ex-chest-xr', from: `${DAY}T08:00:00Z`, to: `${DAY}T18:00:00Z` };

  it('create is insert-if-absent, update is compare-and-set, lists are scoped, a link round-trips', async () => {
    expect(await store.create('REQUEST', 'siteA', 'k1', { n: 1 }, 'OPEN')).toBe(true);
    expect(await store.create('REQUEST', 'siteA', 'k1', { n: 2 }, 'OPEN')).toBe(false);
    expect(await store.create('REQUEST', 'siteB', 'k1', { n: 3 }, 'OPEN')).toBe(true); // same key, another site: independent
    const r = await store.read<{ n: number }>('REQUEST', 'siteA', 'k1'); expect(r).toEqual({ data: { n: 1 }, version: 1 });
    const wins = await Promise.all([store.update('REQUEST', 'siteA', 'k1', { n: 10 }, 1), store.update('REQUEST', 'siteA', 'k1', { n: 11 }, 1)]);
    expect(wins.filter(Boolean)).toHaveLength(1); expect((await store.read('REQUEST', 'siteA', 'k1'))!.version).toBe(2);
    expect((await store.list('REQUEST', 'siteA')).map((x) => x.key)).toEqual(['k1']); expect(await store.list('REQUEST', 'siteC')).toEqual([]);
    expect(await store.read('QUOTE', 'siteA', 'k1')).toBeNull();
    await store.saveCentreLink({ siteId: 'siteA', organizationId: 'o', branchId: null, facilityId: 'f', mode: 'INTERNAL_DEPARTMENT', linkedBy: 'ops', active: true });
    expect(await store.centreLink('siteA')).toMatchObject({ mode: 'INTERNAL_DEPARTMENT', branchId: null }); expect(await store.centreLink('nope')).toBeNull();
  });

  it('the whole journey runs on SQL: request, documents, checks, confirmation, durable idempotency, tenant isolation', async () => {
    const w = await buildWorld({ store });
    const q = await w.call<any>('QUOTE', { serviceRefs: ['ex-chest-xr'] }); const s = (await w.call<any>('AVAILABLE_RESOURCES', WIN)).options[0];
    const body = { quoteId: q.quoteId, payload: { slotRef: s.slotRef, startsAt: s.startsAt, answers: { pregnancyPossible: 'NO' } } };
    const a = await w.call<any>('REQUEST', body, { key: 'sql-key-1' }); const again = await w.call<any>('REQUEST', body, { key: 'sql-key-1' }); expect(again.requestId).toBe(a.requestId);
    await w.call('FULFILLMENT', { requestId: a.requestId, step: 'SUBMIT_DOCUMENT', document: { kind: 'REFERRAL', mime: 'application/pdf', contentBase64: PDF } });
    const rec = (await store.read<RequestRecord>('REQUEST', 'siteIND', a.requestId))!.data;
    const done = await w.svc.decideCheck(w.staff('i1'), 'siteIND', a.requestId, rec.checks[0].checkId, 'PASSED');
    expect(done).toMatchObject({ request: 'CONFIRMED', radiology: { review: 'APPROVED', appointment: 'CONFIRMED' } });
    expect(await c.prisma.radiologySiteRecord.count({ where: { kind: 'REQUEST' } })).toBe(1); expect(await c.prisma.radiologySiteRecord.count({ where: { kind: 'DOCUMENT' } })).toBe(1);
    expect(await w.call('STATUS', { requestId: a.requestId }, { siteId: 'siteDEPT' })).toBeNull(); expect(await w.call('STATUS', { requestId: a.requestId }, { subject: 'other' })).toBeNull();
    const stored = JSON.stringify((await c.prisma.radiologySiteRecord.findMany({})).map((r) => r.data)); expect(stored).not.toContain(PDF); // no document bytes in the database
  });
});
