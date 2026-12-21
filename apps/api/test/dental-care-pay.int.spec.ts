import { createCtx, TestCtx } from './harness';
import { MockDentalCareAdapter } from '../src/dental-care/dental-care-mock.adapter';
import { HttpDentalCareAdapter } from '../src/dental-care/dental-care-http.adapter';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * WS5: Kiorly Pay on Kiorly Dental invoices from the Kiorly patient app, through the patient's own link (Kiorly holds a Passport session, Dental a service
 * credential; Dental's patient shapes are passed through). SYNTHETIC: the mock practice, and a stub server for the HTTP adapter's paths.
 */
describe('dental care: invoices and payments through the patient link (WS5)', () => {
  let c: TestCtx; let mock: MockDentalCareAdapter; let me: { Authorization: string }; let other: { Authorization: string }; let ops: { Authorization: string };
  let linkId = '';
  const gate = () => c.http().put('/api/v1/admin/flags/dental.patient_app/gate').set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const base = () => `/api/v1/me/dental/links/${linkId}`;
  beforeAll(async () => { c = await createCtx(); mock = c.get(MockDentalCareAdapter); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); mock.links.clear(); mock.down = false; mock.payOff = false; mock.pays.length = 0; mock.started.clear();
    me = await c.as('sub_amira'); other = await c.as('sub_other'); ops = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await gate();
    linkId = (await c.http().post('/api/v1/me/dental/links').set(me).send({ orgRef: 'clinic-1', code: 'DENTAL-OK' }).expect(201)).body.id;
  });

  it('own link only: open invoice with what can be paid; part payment with a key, repeat-safe, never above the payable amount; status and refunds read through', async () => {
    const inv = (await c.http().get(`${base()}/invoices`).set(me).expect(200)).body.invoices;
    expect(inv).toEqual([expect.objectContaining({ invoiceId: 'inv-mock-1', currency: 'EGP', totalMinor: 110000, balanceMinor: 80000, payableMinor: 80000 })]);
    expect((await c.http().get(`${base()}/invoices`).set(other).expect(404)).body.code).toBe('LINK_NOT_ACTIVE'); // another patient's link
    const pay = (k?: string, body: Record<string, unknown> = { method: 'card', amountMinor: 30000 }) => { const r = c.http().post(`${base()}/invoices/inv-mock-1/payments`).set(me); return (k ? r.set('idempotency-key', k) : r).send(body); };
    expect((await pay().expect(400)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await pay('dental-pay-0001', { method: 'pos' }).expect(400)).status).toBe(400); // the desk's method, not the patient's
    expect((await pay('dental-pay-0002', { method: 'card', amountMinor: 90000 }).expect(409)).body).toMatchObject({ code: 'OVERPAYMENT', payableMinor: 80000 });
    const a = (await pay('dental-pay-0003').expect(201)).body;
    expect(a).toMatchObject({ invoiceId: 'inv-mock-1', purpose: 'PARTIAL', amountMinor: 30000, status: 'REQUIRES_ACTION', nextAction: { type: 'redirect' } });
    expect((await pay('dental-pay-0003').expect(201)).body.intentId).toBe(a.intentId); // same key, same answer, one payment
    expect(mock.pays).toHaveLength(1);
    expect((await c.http().get(`${base()}/invoices`).set(me).expect(200)).body.invoices[0]).toMatchObject({ startedMinor: 30000, payableMinor: 50000 });
    // the status comes from the clinic (moved there only by its signed callback); a refund then shows on both reads
    Object.assign(mock.pays[0], { status: 'PARTIALLY_REFUNDED', capturedMinor: 30000, refundedMinor: 5000, refunds: [{ refundId: 'rf-mock-1', amountMinor: 5000, status: 'SUCCEEDED', createdAt: new Date().toISOString() }] });
    expect((await c.http().get(`${base()}/payments/${a.intentId}`).set(me).expect(200)).body).toMatchObject({ intentId: a.intentId, status: 'PARTIALLY_REFUNDED', capturedMinor: 30000 });
    expect((await c.http().get(`${base()}/payments`).set(me).expect(200)).body.payments).toHaveLength(1);
    expect((await c.http().get(`${base()}/refunds`).set(me).expect(200)).body.refunds).toEqual([expect.objectContaining({ refundId: 'rf-mock-1', intentId: a.intentId, invoiceId: 'inv-mock-1', currency: 'EGP' })]);
    expect((await c.http().get(`${base()}/payments/pay_unknown`).set(me).expect(404)).body.code).toBe('PAYMENT_NOT_FOUND');
    expect((await c.http().get(`${base()}/payments`).set(other).expect(404)).body.code).toBe('LINK_NOT_ACTIVE');
  });

  it('dental.kiorly_pay off at the practice: invoices and new payments answer 403 FEATURE_DISABLED with its key, payments already made stay readable; clinic down is 503; a revoked link reads nothing', async () => {
    const a = (await c.http().post(`${base()}/invoices/inv-mock-1/payments`).set(me).set('idempotency-key', 'dental-pay-0101').send({ method: 'wallet' }).expect(201)).body;
    expect(a.amountMinor).toBe(80000); // the whole payable balance by default
    mock.payOff = true;
    expect((await c.http().get(`${base()}/invoices`).set(me).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'dental.kiorly_pay' });
    expect((await c.http().post(`${base()}/invoices/inv-mock-1/payments`).set(me).set('idempotency-key', 'dental-pay-0102').send({ method: 'card' }).expect(403)).body.code).toBe('FEATURE_DISABLED');
    expect((await c.http().get(`${base()}/payments/${a.intentId}`).set(me).expect(200)).body.intentId).toBe(a.intentId);
    mock.down = true;
    expect((await c.http().get(`${base()}/payments`).set(me).expect(503)).body.code).toBe('DENTAL_UNAVAILABLE');
    mock.down = false;
    await c.http().delete(`/api/v1/me/dental/links/${linkId}`).set(me).expect(200);
    expect((await c.http().get(`${base()}/payments`).set(me).expect(404)).body.code).toBe('LINK_NOT_ACTIVE');
  });

  it('dental.patient_app off (no gate recorded): every invoice and payment route answers 403 FEATURE_DISABLED before reaching the clinic', async () => {
    await c.reset(); mock.links.clear();
    for (const [m, path] of [['get', '/invoices'], ['post', '/invoices/inv-mock-1/payments'], ['get', '/payments'], ['get', '/payments/pay_x'], ['get', '/refunds']] as const) {
      const r = m === 'get' ? await c.http().get(`/api/v1/me/dental/links/kx_dl_any${path}`).set(me) : await c.http().post(`/api/v1/me/dental/links/kx_dl_any${path}`).set(me).set('idempotency-key', 'dental-pay-0201').send({ method: 'card' });
      expect(r.status).toBe(403); expect(r.body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'dental.patient_app' });
    }
    expect(mock.pays).toHaveLength(0);
  });

  it('HTTP adapter: calls the Dental service-plane twins with the service credential, the link\'s patientRef and the key; passes Dental\'s error code and status through', async () => {
    const seen: { path: string; auth?: string; key?: string; body: Record<string, unknown> }[] = [];
    const srv = createServer((req, res) => {
      let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
        const body = JSON.parse(raw || '{}'); seen.push({ path: req.url!, auth: req.headers.authorization, key: req.headers['idempotency-key'] as string | undefined, body });
        res.setHeader('content-type', 'application/json');
        if (req.url === '/v1/service/pay/invoices/inv-9/payments' && body.method === 'qr') { res.statusCode = 403; return void res.end(JSON.stringify({ error: 'dental.kiorly_pay is off', code: 'FEATURE_DISABLED', key: 'dental.kiorly_pay' })); }
        if (req.url === '/v1/service/pay/invoices') return void res.end(JSON.stringify({ invoices: [] }));
        if (req.url === '/v1/service/pay/invoices/inv-9/payments') return void res.end(JSON.stringify({ intentId: 'pi_1', invoiceId: 'inv-9', purpose: 'FULL', amountMinor: 1, currency: 'EGP', status: 'REQUIRES_ACTION', nextAction: null }));
        if (req.url === '/v1/service/pay/payments/pi_1') return void res.end(JSON.stringify({ intentId: 'pi_1' }));
        if (req.url === '/v1/service/pay/payments') return void res.end(JSON.stringify({ payments: [] }));
        res.end(JSON.stringify({ refunds: [] }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const h = new HttpDentalCareAdapter(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, 'svc-token-synthetic');
      await h.invoices('clinic-1', 'pt-9', 'sub_amira');
      expect((await h.startPayment('clinic-1', 'pt-9', 'sub_amira', 'inv-9', { method: 'card', amountMinor: 1 }, 'k-123456789')).intentId).toBe('pi_1');
      await h.payment('clinic-1', 'pt-9', 'sub_amira', 'pi_1'); await h.payments('clinic-1', 'pt-9', 'sub_amira'); await h.refunds('clinic-1', 'pt-9', 'sub_amira');
      const e = await h.startPayment('clinic-1', 'pt-9', 'sub_amira', 'inv-9', { method: 'qr' }, 'k-223456789').catch((x) => x);
      expect(e).toMatchObject({ code: 'FEATURE_DISABLED', status: 403, transient: false, message: 'dental.kiorly_pay is off', details: { key: 'dental.kiorly_pay' } });
      expect(seen.map((s) => s.path)).toEqual(['/v1/service/pay/invoices', '/v1/service/pay/invoices/inv-9/payments', '/v1/service/pay/payments/pi_1', '/v1/service/pay/payments', '/v1/service/pay/refunds', '/v1/service/pay/invoices/inv-9/payments']);
      expect(seen.every((s) => s.auth === 'Bearer svc-token-synthetic' && s.body.patientRef === 'pt-9' && s.body.kiorlyUserRef === 'sub_amira' && s.body.orgRef === 'clinic-1')).toBe(true);
      expect(seen[1]).toMatchObject({ key: 'k-123456789', body: { method: 'card', amountMinor: 1 } });
    } finally { srv.close(); }
  });
});
