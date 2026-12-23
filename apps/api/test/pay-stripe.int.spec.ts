import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { fakeVendor } from '@kiorly/platform/test-kit/pay-fixtures';
import { __setPspAdapterOverride } from '@kiorly/platform/pay/psp';
import { PspConfigService } from '@kiorly/platform/pay/pay-public';
import { StripePspAdapter } from '@kiorly/platform/pay/psp.vendors';
import { stripeSignatureHeader } from '@kiorly/platform/common/providers/vendors/stripe';
import { resetBreakers } from '@kiorly/platform/pay/psp-breaker';

const BASE = '/api/v1'; const WH = 'whsec_integration_stripe_0001';
const ENV = { STRIPE_API_URL: 'https://api.stripe.test', STRIPE_SECRET_KEY: 'sk_test_integration_0001', STRIPE_WEBHOOK_SECRET: WH };

/** Stripe (TEST MODE) through the real HTTP stack and Postgres: hosted checkout, signed webhook captures once, replay, forgery, a valid-but-ignored event, tampered amount. No network. */
describe('Stripe adapter in Kiorly Pay (test mode)', () => {
  let c: TestCtx; let patient: { Authorization: string }; let pid: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { __setPspAdapterOverride(null); for (const k of ['PAYMENT_MODE', 'PAYMENT_PROVIDER', 'PAYMENT_ENABLED_PSPS', 'PAYMENT_ENVIRONMENT']) delete process.env[k]; await c.close(); });
  beforeEach(async () => {
    Object.assign(process.env, { PAYMENT_MODE: 'real', PAYMENT_PROVIDER: 'vendor', PAYMENT_ENABLED_PSPS: 'stripe', PAYMENT_ENVIRONMENT: 'sandbox' }); await c.reset(); c.get(PspConfigService).invalidate(); c.flags.invalidate(); resetBreakers();
    patient = await c.as('sub_amira'); c.kiorly.slots = [futureSlot(72)]; pid = await seedProvider(c, { fee: 600, depositAmount: 500 });
    await c.http().put(`${BASE}/me/profile`).set(patient).send({ nameEn: 'Amira' }).expect(200);
    const vendor = fakeVendor([{ match: '/v1/checkout/sessions', method: 'POST', reply: [() => ({ json: { id: `cs_test_${Math.random().toString(36).slice(2, 10)}`, url: 'https://checkout.stripe.test/c/pay' } })] }]);
    __setPspAdapterOverride((name, s) => (name === 'stripe' ? new StripePspAdapter(ENV, vendor.fn, s) : null));
  });
  const book = async () => { const h = await c.http().post(`${BASE}/bookings`).set(patient).send({ providerId: pid, typeId: 'typ_1', ...c.kiorly.slots[0] }).expect(201); await c.http().post(`${BASE}/bookings/${h.body.id}/confirm`).set(patient).send({ marketplaceConsent: true, remindersConsent: true }).expect(200); return h.body.id as string; };
  const hook = (evt: object, secret = WH, t?: number) => { const raw = JSON.stringify(evt); return c.http().post(`${BASE}/pay/webhooks/stripe`).set('content-type', 'application/json').set('stripe-signature', stripeSignatureHeader(secret, raw, t)).send(raw); };

  it('hosted checkout, one capture per event, replay is a DUPLICATE, forged signature and replay are 400, a tampered amount is refused, a valid unrelated event is acknowledged with 200', async () => {
    const id = await book();
    const co = await c.http().post(`${BASE}/bookings/${id}/deposit-checkout`).set(patient).send({ psp: 'stripe' });
    if (co.status !== 200) throw new Error(`checkout ${co.status} ${JSON.stringify(co.body)}`);
    const p = await c.prisma.paymentIntent.findFirstOrThrow({ where: { bookingId: id } });
    expect(p).toMatchObject({ psp: 'stripe', amountMinor: 50000 }); expect(p.pspRef).toMatch(/^cs_test_/);
    const evt = (o: Record<string, unknown> = {}) => ({ id: 'evt_1', created: Math.floor(Date.now() / 1000), type: 'checkout.session.completed', data: { object: { id: p.pspRef, client_reference_id: p.id, payment_status: 'paid', amount_total: 50000, currency: 'egp', ...o } } });
    await hook(evt(), 'whsec_forged_000000000').expect(400);
    await hook(evt(), WH, Math.floor(Date.now() / 1000) - 3600).expect(400); // replay window
    await hook(evt({ amount_total: 1 })).expect(409); // amount differs from the intent: refused (conflict), nothing captured
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('CREATED');
    expect((await hook(evt()).expect(200)).body.status).toBe('CAPTURED');
    expect((await hook(evt()).expect(200)).body.status).toBe('DUPLICATE');
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('CAPTURED');
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1);
    expect((await hook({ id: 'evt_ign', created: Math.floor(Date.now() / 1000), type: 'customer.created', data: { object: { id: 'cus_1' } } }).expect(200)).body.status).toBe('IGNORED');
  });
});
