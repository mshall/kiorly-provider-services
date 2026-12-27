import { createCtx, TestCtx } from './harness';
import { FakePartner } from './fake-partner';
import { MARKETPLACE_OWNED_ACCESS, MARKETPLACE_OWNED_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';

/**
 * F-01 / D10 (V20.2 independence journey, partner webhook step): with the Marketplace ABSENT (every MARKETPLACE_OWNED_READS / ACCESS operation refused with 503, the provider
 * bridge's own denial) the partner registry is the provider's own table: inbound partner webhook authentication, outbound connections, the pharmacy directory and the ops
 * registration list all work from the provider database. FIXTURE_TESTED (private Postgres, in-process fake partners, synthetic keys).
 */
describe('F-01: partner registry without the Marketplace (provider-owned)', () => {
  let c: TestCtx; let ph: FakePartner; let stranger: FakePartner; let admin: { Authorization: string }; let regId: string;
  beforeAll(async () => {
    c = await createCtx({ marketplaceDenied: true });
    // a registered partner with its OWN keys (no env default can authenticate it) and one that was never registered
    ph = await new FakePartner('pharmacy', { clientKey: 'kp_registered', clientSecret: 'sec_registered', webhookSecret: 'wh_registered', pharmacies: [{ id: 'ph_r1', name: 'Registered Pharmacy' }], setEnv: false }).start();
    stranger = await new FakePartner('pharmacy', { clientKey: 'kp_stranger', clientSecret: 'sec_stranger', webhookSecret: 'wh_stranger', setEnv: false }).start();
  });
  afterAll(async () => { await c.close(); await Promise.all([ph.stop(), stranger.stop()]); });
  beforeEach(async () => {
    await c.reset();
    admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    regId = (await c.get(PartnerRegistry).upsert('pharmacy', undefined, { name: 'Registered Pharmacy', baseUrl: ph.url, clientKey: 'kp_registered', clientSecret: 'sec_registered', webhookSecret: 'wh_registered' })).id;
  });

  it('control: the Marketplace tables really are unreachable in this suite (the bridge refuses every operation)', async () => {
    await expect((c.get<any>(MARKETPLACE_OWNED_READS as never) as any).partnerRegistration.findMany({})).rejects.toMatchObject({ status: 503 });
    await expect((c.get<any>(MARKETPLACE_OWNED_ACCESS as never) as any).partnerRegistration().findMany({})).rejects.toBeDefined();
  });

  it('inbound: a registered partner key authenticates its signed event; wrong signature, unknown key and a paused registration are 401', async () => {
    const e = ph.event('OrderRejected', { orderId: 'unknown', pharmacyId: 'ph_r1', rejectedAt: new Date().toISOString(), reason: 'x' }, { eventId: 'pev_f01_1' });
    await c.http().post(e.path).set({ ...e.headers, 'x-kiorly-signature': 'sha256=bad' }).send(e.body).expect(401);
    await c.http().post(e.path).set(e.headers).send(e.body).expect(200);
    expect((await c.http().post(e.path).set(e.headers).send(e.body).expect(200)).body.status).toBe('DUPLICATE'); // replay: single effect
    const s = stranger.event('OrderRejected', { orderId: 'unknown', pharmacyId: 'ph_s1', rejectedAt: new Date().toISOString(), reason: 'x' });
    await c.http().post(s.path).set(s.headers).send(s.body).expect(401); // never registered: unknown client key
    await c.get(PartnerRegistry).upsert('pharmacy', regId, { active: false });
    const again = ph.event('OrderRejected', { orderId: 'unknown', pharmacyId: 'ph_r1', rejectedAt: new Date().toISOString(), reason: 'x' });
    await c.http().post(again.path).set(again.headers).send(again.body).expect(401); // inactive registration
  });

  it('outbound and ops: connection, directory fan-out and the ops registration list come from the provider table', async () => {
    const conn = await c.get(PartnerRegistry).conn('PHARMACY', regId);
    expect(conn.clientKey).toBe('kp_registered'); expect(conn.clientSecret).toBe('sec_registered');
    const auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    // the same launch-gate fixture the other partner suites use (test database only): the flag is gated by default
    await c.http().put('/api/v1/admin/flags/kiorly.pharmacy_orders/gate').set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://dev.invalid/x' });
    const list = (await c.http().get('/api/v1/pharmacy/pharmacies').set(auth).expect(200)).body;
    expect(list.map((p: any) => [p.id, p.partnerId])).toEqual([['ph_r1', regId]]);
    const regs = (await c.http().get('/api/v1/admin/partners').set(admin).expect(200)).body;
    expect(regs.map((r: any) => r.id)).toContain(regId);
    expect(JSON.stringify(regs)).not.toContain('sec_registered'); expect(JSON.stringify(regs)).not.toContain('wh_registered'); // secrets are never returned
  });
});
