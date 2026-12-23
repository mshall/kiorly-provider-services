import { createCtx, productHeaders, TestCtx } from './harness';
import { CatalogService } from '../src/catalog/catalog-public';
import { book, marketplaceFixture, V1 } from './control-center-ao-helpers';

/**
 * Control Center A–O business acceptance (master prompt §38): product-continuity scenarios C and J.
 * Real HTTP through the full AppModule on a private per-run Postgres; the Clinic side is the in-process FakeKiorly. Synthetic data only.
 */
describe('Control Center A–O acceptance: product continuity (real API)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.CONTROL_CENTER_ENABLED; delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); delete process.env.CONTROL_CENTER_ENABLED; });
  afterEach(() => { delete process.env.CONTROL_CENTER_ENABLED; delete process.env.KX_PAY_ORCHESTRATION; });

  const searchIds = async () => {
    const r = (await c.http().get(`${V1}/search/providers`).query({ market: 'EG' }).expect(200)).body;
    return JSON.stringify(r);
  };

  describe('Scenario C — Marketplace suspension keeps Business running', () => {
    it('C1: a listing suspended on the Marketplace disappears from search and is not bookable, while the same clinic keeps transacting on Business', async () => {
      const TENANT = 'org_ao_clinic';
      const { providerId, patient } = await marketplaceFixture(c, { tenantId: TENANT });
      expect(await searchIds()).toContain(providerId);
      expect((await c.http().get(`${V1}/providers/${providerId}`).expect(200)).body.bookable).toBe(true);

      // Kiorly (Clinic) reports the listing SUSPENDED on the Marketplace
      Object.assign(c.kiorly.providers[0], { status: 'SUSPENDED', updatedAt: new Date(Date.now() + 1000).toISOString() });
      await c.get(CatalogService).syncOnce({ full: true });
      expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: providerId } })).status).toBe('SUSPENDED');
      expect(await searchIds()).not.toContain(providerId);
      const prof = await c.http().get(`${V1}/providers/${providerId}`);
      if (prof.status === 200) expect(prof.body.bookable).toBe(false); else expect(prof.status).toBe(404);
      const hold = await c.http().post(`${V1}/bookings`).set(patient).send({ providerId, typeId: 'typ_1', ...c.kiorly.slots[0] });
      expect(hold.status).toBeGreaterThanOrEqual(400);
      expect(await c.prisma.bookingIntent.count({ where: { providerId } })).toBe(0);

      // TODO(owner: marketplace two-service suite, aa724): the Kiorly Pay orchestration activation (control-plane propose/approve of a STANDALONE merchant document, then POST payment-intents for kiorly-clinic) needs the
      // marketplace-owned versionedConfig handle (propose refused: versionedConfig.resolve is owned by the marketplace). The assertion (a STANDALONE kiorly-clinic payment intent still answers 201 while the listing is suspended) stays in test-two-service.
      // Clinic → platform events for that tenant are still accepted (Business commission/settlement keeps flowing)
      const wh = await c.webhook('COMMISSION_CHARGE_CREATED', { chargeId: 'chg_ao_c1', appointmentId: 'apt_in_clinic_1', amount: '30.00', currency: 'EGP', status: 'PENDING', tenantId: TENANT, clinicId: TENANT, decisionAmount: '30.00', disputeDeadline: '2026-12-30T00:00:00Z', feeBasisMinor: 30000 }, { aggregateId: 'apt_in_clinic_1', eventId: 'e_ao_c1' });
      expect([200, 202]).toContain(wh.status);

      // TODO(owner: marketplace two-service suite, aa724): the Business console GET /admin/providers?status=SUSPENDED is a marketplace-served route (not in the provider OpenAPI); its assertion (the suspended provider is listed for business_super_admin) stays in test-two-service.
    });

    it('C2: a suspension does not rewrite history — an existing booking and its row survive the status change', async () => {
      const { providerId, patient } = await marketplaceFixture(c);
      const bookingId = await book(c, patient, providerId);
      const before = await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: bookingId } });
      Object.assign(c.kiorly.providers[0], { status: 'SUSPENDED', updatedAt: new Date(Date.now() + 1000).toISOString() });
      await c.get(CatalogService).syncOnce({ full: true });
      const after = await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: bookingId } });
      expect({ id: after.id, providerId: after.providerId, startsAt: after.startsAt, createdAt: after.createdAt }).toEqual({ id: before.id, providerId: before.providerId, startsAt: before.startsAt, createdAt: before.createdAt });
      expect(JSON.stringify((await c.http().get(`${V1}/bookings/${bookingId}`).set(patient).expect(200)).body)).toContain(bookingId);
    });
  });

  describe('Scenario J — Control Center outage does not stop product APIs', () => {
    // TODO(owner: marketplace two-service suite, aa724): J1 drives the Control Center APIs (markets, support-tickets, approvals-inbox, commercial-simulate, admin/internal/me, admin/bookings), all marketplace-served,
    // with CONTROL_CENTER_ENABLED=false. It stays in test-two-service unchanged; its provider half (patient search, provider profile, booking, commission webhook, flag snapshot answer while the CC is off) is covered below.
    it.todo('J1: with CONTROL_CENTER_ENABLED=false the CC APIs refuse while patient, provider and partner APIs keep answering; switching back restores CC');
    it('J1 (provider half): with CONTROL_CENTER_ENABLED=false the patient, provider and partner APIs served here keep answering', async () => {
      const { providerId, patient } = await marketplaceFixture(c);
      process.env.CONTROL_CENTER_ENABLED = 'false';
      await c.http().get(`${V1}/health/ready`).expect(200);
      expect(await searchIds()).toContain(providerId);
      await c.http().get(`${V1}/providers/${providerId}`).expect(200);
      const bookingId = await book(c, patient, providerId);
      expect(JSON.stringify((await c.http().get(`${V1}/bookings`).set(patient).expect(200)).body)).toContain(bookingId);
      const wh = await c.webhook('COMMISSION_CHARGE_CREATED', { chargeId: 'chg_ao_j1', appointmentId: 'apt_j1', amount: '10.00', currency: 'EGP', status: 'PENDING', tenantId: 'org_ao_clinic', clinicId: 'org_ao_clinic', decisionAmount: '10.00', disputeDeadline: new Date(Date.now() + 5 * 86_400_000).toISOString() });
      expect([200, 202]).toContain(wh.status);
      const snapPath = `${V1}/control/v1/flags/snapshot`;
      await c.http().get(snapPath).query({ product: 'kiorly-clinic' }).set(productHeaders('kiorly-clinic', snapPath)).expect(200);
    });
  });
});
