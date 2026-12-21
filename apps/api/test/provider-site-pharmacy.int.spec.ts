import { createCtx, TestCtx } from './harness';
import { AdapterGateway, ProductBindingRegistry, checkAdapterDeclaration } from '../src/provider-sites/provider-sites-public';
import type { RequestAck } from '../src/provider-sites/provider-sites-public';
import { PrismaPharmacySiteStore } from '../src/provider-site-pharmacy/prisma-store';
import { PharmacySiteAdapter } from '../src/provider-site-pharmacy/pharmacy-site.adapter';
import { PharmacySiteService } from '../src/provider-site-pharmacy/pharmacy-site.service';
import { PharmacyStoreConflict, type SiteOrderRecord } from '../src/provider-site-pharmacy/pharmacy-site.ports';
import { SITE_A, build, guest, T0 } from '../src/provider-site-pharmacy/pharmacy-site.testkit';
import { newJourney, type CallContext } from '../src/provider-sites/provider-sites-public';
import { refOf } from '../src/provider-site-pharmacy/pharmacy-site-core';

/** PROVIDER SITES V6-F Pharmacy adapter: wiring in the real application and the durable store on a real database. Synthetic data only; the pharmacy system itself is the fixture. */
describe('provider site pharmacy (real database)', () => {
  let c: TestCtx; let store: PrismaPharmacySiteStore;
  beforeAll(async () => { c = await createCtx(); store = new PrismaPharmacySiteStore(c.prisma as never); });
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { await c.prisma.pharmacySiteOrder.deleteMany({}); await c.prisma.pharmacySiteQuote.deleteMany({}); });

  const rec = (id: string, key: string, o: Partial<SiteOrderRecord> = {}): SiteOrderRecord => ({
    requestId: id, siteId: 'site-int', organizationId: 'org-int', branchId: null, correlationId: `corr-${id}`, requestKey: key, quoteId: null, path: 'CART', pharmacyBranchId: 'br-1', backendOrderId: `kx_ph_${id}`,
    ownerSub: 'guest:ph:x', ownerKind: 'GUEST', guestSessionHash: 'h', contactPhoneHash: 'p', journey: newJourney({ journeyId: id, correlationId: `corr-${id}`, siteId: 'site-int', product: 'PHARMACY', paymentRequired: true }), stage: 'AWAITING_PAYMENT',
    method: 'PICKUP', paymentMethod: 'ONLINE', scheduledFor: null, lines: [], rxItemCount: 0, quotedTotalMinor: 100, receiptNo: null, receiptClaimHash: null, claimedAt: null, reorderOf: null, source: 'DIRECT', commercialSource: 'KIORLY_DIRECT',
    lastBackendVersion: -1, version: 1, createdAt: T0.toISOString(), updatedAt: T0.toISOString(), ...o,
  });

  it('the adapter and the PHARMACY binding are registered in the running application, and an unmapped organisation is entitled to nothing', async () => {
    const gw = c.get(AdapterGateway); expect(gw.has('PHARMACY')).toBe(true);
    expect(gw.declared('PHARMACY')!.CONFIRM).toMatchObject({ support: 'UNSUPPORTED' });
    const b = c.get(ProductBindingRegistry).list().find((x) => x.product === 'PHARMACY')!; expect(b).toBeDefined();
    expect(await b.entitledModules({ siteId: 's', organizationId: 'org-unmapped', branchId: null } as never)).toEqual([]);
    expect(checkAdapterDeclaration(new PharmacySiteAdapter(c.get(PharmacySiteService)))).toEqual([]);
  });
  it('the same request key makes one record (unique index), and the replay returns the stored one', async () => {
    const a = await store.createOrder(rec('r1', 'key-1')); expect(a.created).toBe(true);
    const b = await store.createOrder(rec('r2', 'key-1', { backendOrderId: 'kx_ph_other' })); expect(b.created).toBe(false); expect(b.record.requestId).toBe('r1');
    expect(await c.prisma.pharmacySiteOrder.count()).toBe(1);
  });
  it('one pharmacy order maps to one site record', async () => {
    await store.createOrder(rec('r1', 'key-1'));
    await expect(store.createOrder(rec('r2', 'key-2', { backendOrderId: 'kx_ph_r1' }))).rejects.toBeTruthy();
  });
  it('optimistic version: of two concurrent updates with the same base exactly one wins', async () => {
    await store.createOrder(rec('r1', 'key-1'));
    const r = await Promise.allSettled([store.updateOrder('r1', 1, { stage: 'WITH_PHARMACIST' }), store.updateOrder('r1', 1, { stage: 'REJECTED' })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.find((x) => x.status === 'rejected')).toMatchObject({ reason: expect.any(PharmacyStoreConflict) });
    expect((await store.getOrder('site-int', 'r1'))!.version).toBe(2);
  });
  it('a record is visible only on its own site, and open journeys are listed for the reconcile job', async () => {
    await store.createOrder(rec('r1', 'key-1'));
    expect(await store.getOrder('site-other', 'r1')).toBeNull(); expect(await store.getOrder('site-int', 'r1')).not.toBeNull();
    expect((await store.listOpen(10)).map((x) => x.requestId)).toEqual(['r1']);
    expect((await store.listByOwner('site-int', 'guest:ph:x')).length).toBe(1); expect(await store.listByOwner('site-other', 'guest:ph:x')).toEqual([]);
  });
  it('the whole journey runs on the durable store: quote, request, replay after a restart, status, receipt', async () => {
    const env = build({ store });
    const actor = guest(); const contact = { name: 'Test Patient', phone: '+201000000001' };
    const q = await env.call<{ quoteId: string }>(SITE_A, 'QUOTE', actor, { serviceRefs: [], lines: [{ ref: refOf({ kind: 'ITEM', branchId: 'br-1', sku: 'sku-a' }), qty: 2 }], fulfilment: { method: 'PICKUP' } });
    const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', actor, { quoteId: q.quoteId, contact }, 'int-key');
    const ctx: CallContext = { siteId: SITE_A.siteId, organizationId: SITE_A.organizationId, branchId: null, product: 'PHARMACY', locale: 'ar', correlationId: 'c2', idempotencyKey: 'int-key', source: 'DIRECT', actor };
    const again = await env.svc.request(ctx, { quoteId: q.quoteId, contact }); expect(again.requestId).toBe(ack.requestId); expect(env.backend.orders.size).toBe(1);
    const id = [...env.backend.orders.keys()][0]!;
    env.backend.pay(id); env.backend.pharmacistAccept(id); env.backend.markReady(id); env.backend.handover(id);
    const s = await env.call<{ release: string; fulfillment: string; pharmacy: { receipt: { receiptNo: string } } }>(SITE_A, 'STATUS', actor, { requestId: ack.requestId });
    expect(s).toMatchObject({ fulfillment: 'COMPLETED', release: 'RELEASED' }); expect(s.pharmacy.receipt.receiptNo).toMatch(/^RCP-/);
    const row = await c.prisma.pharmacySiteOrder.findUniqueOrThrow({ where: { requestId: ack.requestId } }); expect(row.open).toBe(false); expect(row.receiptNo).toBe(s.pharmacy.receipt.receiptNo);
    expect(JSON.stringify(row)).not.toContain('Test Patient'); expect(JSON.stringify(row)).not.toContain('+201000000001');
    expect(env.backend.sales).toHaveLength(1);
  });
});
