import { createCtx, seedProvider, TestCtx } from './harness';

describe('provider signals on cards (Depth 05)', () => {
  let c: TestCtx; let ops: { Authorization: string }; let pid: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); pid = await seedProvider(c); ops = await c.as('ops_a', { roles: ['ops_admin'] }); });

  it('cards carry review provenance and signals; a provider with no history is suppressed as SPARSE, never shown as zero or as a score', async () => {
    const item = (await c.http().get('/api/v1/search/providers').expect(200)).body.items[0];
    expect(item.reviews).toEqual({ verifiedCount: expect.any(Number), provenance: 'COMPLETED_ENCOUNTER', moderated: true });
    expect(item.signals.scope).toBe('MARKETPLACE_OBSERVED');
    expect(item.signals.signals.map((s: { key: string }) => s.key)).toEqual(['confirmation_speed', 'facility_cancellations', 'slot_accuracy']);
    expect(item.signals.signals.every((s: { suppressed: boolean; value: unknown; reason: string }) => s.suppressed && s.value === null && s.reason === 'SPARSE')).toBe(true);
    expect(JSON.stringify(item)).not.toMatch(/punctual|waitTime|qualityScore/i);
  });

  it('a facility dispute is recorded by operations with a reason, shown as open, and resolved by a person; both are audited', async () => {
    await c.http().post(`/api/v1/admin/provider-signals/${pid}/dispute`).set(ops).send({ reason: 'x' }).expect(400);
    await c.http().post(`/api/v1/admin/provider-signals/${pid}/dispute`).send({ reason: 'facility says the cancellations were patient-initiated' }).expect(401);
    await c.http().post(`/api/v1/admin/provider-signals/${pid}/dispute`).set(ops).send({ reason: 'facility says the cancellations were patient-initiated' }).expect(200);
    expect((await c.http().get('/api/v1/search/providers').expect(200)).body.items[0].signals.dispute.open).toBe(true);
    await c.http().post(`/api/v1/admin/provider-signals/${pid}/dispute/resolve`).set(ops).send({ reason: 'checked the records, figures stand' }).expect(200);
    expect((await c.http().get('/api/v1/search/providers').expect(200)).body.items[0].signals.dispute.open).toBe(false);
    const audits = await c.prisma.auditLog.findMany({ where: { resource: 'ProviderSignals', resourceId: pid }, orderBy: { createdAt: 'asc' } });
    expect(audits.map((a) => a.action)).toEqual(['signals.dispute.open', 'signals.dispute.resolve']);
  });

  it('an appeal of a review is only for its author: an unknown or foreign review is 404', async () => {
    const patient = await c.as('sub_pat');
    await c.http().post('/api/v1/feedback/reviews/does-not-exist/appeal').set(patient).send({ reason: 'NOT_OFFENSIVE' }).expect(404);
  });
});
