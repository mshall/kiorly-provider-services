import { createCtx, TestCtx } from './harness';
import { MockDentalCareAdapter } from '../src/dental-care/dental-care-mock.adapter';
import { HttpDentalCareAdapter } from '../src/dental-care/dental-care-http.adapter';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Patient app plane for Kiorly Dental (`dental.patient_app`, launch-locked, counsel sign-off). Synthetic data; the clinic side is a mock or a stub server. */
describe('dental care in the patient app', () => {
  let c: TestCtx; let mock: MockDentalCareAdapter; let me: { Authorization: string }; let other: { Authorization: string }; let ops: { Authorization: string };
  const FLAG = 'dental.patient_app';
  const gate = () => c.http().put(`/api/v1/admin/flags/${FLAG}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const link = (as = me, code = 'DENTAL-OK') => c.http().post('/api/v1/me/dental/links').set(as).send({ orgRef: 'clinic-1', code });
  beforeAll(async () => { c = await createCtx(); mock = c.get(MockDentalCareAdapter); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); mock.links.clear(); mock.requests.length = 0; mock.down = false; me = await c.as('sub_amira'); other = await c.as('sub_other'); ops = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] }); });

  it('flag OFF (default, launch-locked): linking, reading and requesting answer 403 FEATURE_DISABLED; listing links works and is empty', async () => {
    expect((await link()).body).toMatchObject({ code: 'FEATURE_DISABLED', key: FLAG });
    expect((await c.http().get('/api/v1/me/dental').set(me)).status).toBe(403);
    expect((await c.http().post('/api/v1/me/dental/links/kx_dl_x/appointment-request').set(me).send({})).status).toBe(403);
    expect((await c.http().get('/api/v1/me/dental/links').set(me).expect(200)).body.items).toEqual([]);
    expect(await c.prisma.dentalLink.count()).toBe(0);
  });

  it('flag ON: a wrong code is refused; the right code links; the home shows the plan, visits and recalls read live; nothing from the clinic is stored', async () => {
    await gate();
    expect((await link(me, 'WRONG-CODE')).body).toMatchObject({ code: 'LINK_CODE_INVALID' }); expect(await c.prisma.dentalLink.count()).toBe(0);
    const l = (await link().expect(201)).body; expect(l.id).toMatch(/^kx_dl_/); expect(l.clinicName).toContain('Nile Smile');
    const home = (await c.http().get('/api/v1/me/dental').set(me).expect(200)).body.items[0];
    expect(home.clinic.name).toContain('Nile Smile'); expect(home.plans[0].phases[0].items.length).toBe(2); expect(home.plans[0].totalMinor).toBe(110000); expect(home.appointments[0].state).toBe('BOOKED'); expect(home.recalls[0].kind).toBe('CHECKUP');
    const row = await c.prisma.dentalLink.findFirst(); expect(Object.keys(row!).sort()).toEqual(['clinicName', 'createdAt', 'id', 'orgRef', 'patientRef', 'revokedAt', 'sub']);
  });

  it("another person's account cannot read or revoke my link; links are per account", async () => {
    await gate(); const l = (await link().expect(201)).body;
    expect((await c.http().get('/api/v1/me/dental').set(other).expect(200)).body.items).toEqual([]);
    expect((await c.http().delete(`/api/v1/me/dental/links/${l.id}`).set(other)).status).toBe(404);
    expect((await c.http().post(`/api/v1/me/dental/links/${l.id}/appointment-request`).set(other).send({})).status).toBe(404);
    expect((await c.http().get('/api/v1/me/dental/links').set(me).expect(200)).body.items.length).toBe(1);
  });

  it('asking for a visit goes to the clinic once; a clinic that is down answers 503 retryable and the other clinics still show', async () => {
    await gate(); const l = (await link().expect(201)).body;
    expect((await c.http().post(`/api/v1/me/dental/links/${l.id}/appointment-request`).set(me).send({ note: 'toothache' }).expect(200)).body.duplicate).toBe(false);
    expect((await c.http().post(`/api/v1/me/dental/links/${l.id}/appointment-request`).set(me).send({}).expect(200)).body.duplicate).toBe(true);
    mock.down = true;
    const r = await c.http().post(`/api/v1/me/dental/links/${l.id}/appointment-request`).set(me).send({}); expect(r.status).toBe(503); expect(r.body.code).toBe('DENTAL_UNAVAILABLE');
    const h = (await c.http().get('/api/v1/me/dental').set(me).expect(200)).body.items[0]; expect(h.unavailable).toBe(true); expect(h.plans).toEqual([]); expect(h.clinic.name).toContain('Nile Smile');
  });

  it('unlinking is not behind the flag (always possible) and nothing is read through a revoked link', async () => {
    await gate(); const l = (await link().expect(201)).body;
    expect((await c.http().delete(`/api/v1/me/dental/links/${l.id}`).set(me).expect(200)).body.revoked).toBe(true);
    expect((await c.http().get('/api/v1/me/dental/links').set(me).expect(200)).body.items).toEqual([]);
    expect((await c.http().delete(`/api/v1/me/dental/links/${l.id}`).set(me)).status).toBe(404);
    expect(mock.links.size).toBe(0);
  });

  it('the real adapter speaks the Dental API service plane (stub server): bearer credential, idempotency key, error codes mapped, unreachable is transient', async () => {
    const seen: { path: string; auth: string; key: string | undefined; body: any }[] = [];
    const srv = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { const body = b ? JSON.parse(b) : {}; seen.push({ path: req.url ?? '', auth: String(req.headers.authorization), key: req.headers['idempotency-key'] as string | undefined, body });
      if (req.url === '/v1/service/link/redeem') { if (body.code === 'BAD') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ code: 'LINK_CODE_INVALID', message: 'wrong' })); } res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ patientRef: 'p9', clinicName: 'Stub Dental' })); }
      res.writeHead(500, { 'content-type': 'application/json' }); res.end('{}'); }); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const a = new HttpDentalCareAdapter(base, 'service-token-123', 2000);
      expect(await a.redeem('clinic-1', 'GOOD', 'sub_a', 'k-0000001')).toEqual({ patientRef: 'p9', clinicName: 'Stub Dental' });
      expect(seen[0]).toMatchObject({ path: '/v1/service/link/redeem', auth: 'Bearer service-token-123', key: 'k-0000001', body: { code: 'GOOD', kiorlyUserRef: 'sub_a', orgRef: 'clinic-1' } });
      await expect(a.redeem('clinic-1', 'BAD', 'sub_a', 'k-0000002')).rejects.toMatchObject({ code: 'LINK_CODE_INVALID', transient: false });
      await expect(a.home('clinic-1', 'p9', 'sub_a')).rejects.toMatchObject({ transient: true });
      await expect(new HttpDentalCareAdapter('', '', 500).home('c', 'p', 'u')).rejects.toMatchObject({ code: 'NOT_CONFIGURED', transient: true });
      await expect(new HttpDentalCareAdapter('http://127.0.0.1:1', 'tok', 500).home('c', 'p', 'u')).rejects.toMatchObject({ code: 'UNREACHABLE', transient: true });
    } finally { await new Promise((r) => srv.close(r)); }
  });
});
