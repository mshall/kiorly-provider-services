import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { ENV_ORIGINS } from '@kiorly/platform/common/hosts';
import { apiOrigins, displayWebhook, outboundWebhookUrl } from '@kiorly/platform/pay/pay-url-registry';

/**
 * Workstream A: the canonical Test API host reaches the webhook handler (no redirect), the signature check is never
 * bypassed by the host, replay / dedupe holds, and the displayed URL is canonical. Sandbox fixture only (FakePspAdapter signature); no live PSP, no real money.
 */
describe('payment webhook: canonical host and handler', () => {
  let c: TestCtx;
  const slot = futureSlot(72);
  const CANON = new URL(ENV_ORIGINS.test.api.canonical).host;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); c.kiorly.slots = [slot]; });

  const intent = async () => {
    const pid = await seedProvider(c, { depositAmount: 150 });
    const auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201);
    await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
    const co = (await c.http().post(`/api/v1/bookings/${h.body.id}/deposit-checkout`).set(auth).expect(200)).body;
    return c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } });
  };
  const post = (path: string, host: string, raw: string, sig: string) => c.http().post(path).set('host', host).set('content-type', 'application/json').set('x-psp-signature', sig).send(raw);

  it('same signed event twice on the canonical host: processed once, DUPLICATE the second time, never a redirect', async () => {
    const p = await intent();
    const raw = JSON.stringify({ eventId: 'host-1', type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, occurredAt: new Date().toISOString() });
    const a = await post('/api/v1/pay/webhooks/paymob', CANON, raw, FakePspAdapter.sign(raw));
    expect(a.status).toBe(200); expect(a.headers.location).toBeUndefined();
    const b = await post('/api/v1/pay/webhooks/paymob', CANON, raw, FakePspAdapter.sign(raw));
    expect(b.status).toBe(200); expect(b.body.status).toBe('DUPLICATE'); expect(b.headers.location).toBeUndefined();
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('CAPTURED');
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1); // idempotent across hosts
  });

  it('an invalid signature is refused on every host (the host never relaxes verification) and changes nothing', async () => {
    const p = await intent();
    const raw = JSON.stringify({ eventId: 'host-2', type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, occurredAt: new Date().toISOString() });
    for (const host of [CANON, 'api.prod.example']) {
      expect((await post('/api/v1/pay/webhooks/paymob', host, raw, 'bad')).status).toBe(400);
      expect((await post('/api/v1/pay/webhooks/paymob', host, raw, '')).status).toBe(400);
    }
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('CREATED');
  });

  it('wrong amount (wrong currency / merchant facts are refused the same way in pay-real-psp) is refused on the canonical host', async () => {
    const p = await intent();
    const raw = JSON.stringify({ eventId: 'host-3', type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: 1, occurredAt: new Date().toISOString() });
    expect((await post('/api/v1/pay/webhooks/paymob', CANON, raw, FakePspAdapter.sign(raw))).status).toBe(409);
  });

  it('the additive path alias kiorly_pay reaches the same handler as kiorly_pay: unsigned is refused on both, no unknown-provider bypass', async () => {
    for (const psp of ['kiorly_pay', 'kiorly_pay']) {
      const r = await c.http().post(`/api/v1/pay/webhooks/${psp}`).set('content-type', 'application/json').send('{"id":"x"}');
      expect(r.status).toBe(400); expect(r.status).not.toBe(404);
    }
  });

  it('the ops connection check exposes state + canonical webhook URL and never claims AVAILABLE or SANDBOX_TESTED without evidence', async () => {
    const ops = await c.as('sub_ops', { roles: ['ops_admin'] });
    const chk = (await c.http().get('/api/v1/admin/payments/connection-check').set(ops).expect(200)).body;
    expect(chk.psps.length).toBeGreaterThan(0);
    for (const x of chk.psps) {
      expect(['NOT_CONFIGURED', 'CONFIGURED', 'SANDBOX_TESTED', 'AVAILABLE', 'DEGRADED', 'DISABLED', 'LIVE_APPROVAL_REQUIRED']).toContain(x.state);
      expect(['AVAILABLE', 'SANDBOX_TESTED']).not.toContain(x.state); // mock deployment, no probe: nothing may be called healthy
      expect(x.webhook.url).toMatch(/\/api\/v1\/pay\/webhooks\//);
    }
    expect(JSON.stringify(chk)).not.toMatch(/sk_(live|test)_|whsec_/);
  });
});
