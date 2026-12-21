import { KIORLY_HEADERS, signKiorlyRequest, validateProviderDomain } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';

/**
 * Contract test (contracts 1.78.0, the provider-onboarding OpenAPI document v1, base /api/v1/partners/v1): the signed product API. EVERY response is validated
 * against the contract's schemas, so the platform and the contract cannot drift apart again (the Clinic's signed client found five mismatches at 1.72.0).
 * The organisation is the authenticated one (X-Kiorly-Org-Ref), never a body field; another organisation's application is 404. Synthetic data only.
 */
const BASE = '/api/v1/partners/v1/provider-applications';
const CLINIC = { key: 'kx_dev_client', secret: 'kx_dev_webhook_secret' };
const BODY = { market: 'EG', verticals: ['CLINIC'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' };

describe('provider applications: signed product API matches the contract', () => {
  let c: TestCtx;
  const signed = (method: 'GET' | 'POST', path: string, org: string, body?: unknown) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: CLINIC.key, clientSecret: CLINIC.secret, method, path, body: raw });
    const h: Record<string, string> = { ...(s.headers as Record<string, string>), 'X-Kiorly-Org-Ref': org };
    delete h[KIORLY_HEADERS.clientSecret];
    const r = method === 'GET' ? c.http().get(path).set(h) : c.http().post(path).set({ ...h, 'content-type': 'application/json' });
    return method === 'GET' ? r : r.send(raw);
  };
  const valid = (entity: 'ProviderApplication' | 'ActivationDecision', body: unknown) => expect(validateProviderDomain(entity, body)).toEqual([]);

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  it('create, read, submit, evidence and activation all answer contract-valid bodies; the organisation is the signed one', async () => {
    const created = await signed('POST', BASE, 'org_alpha', { ...BODY, orgRef: 'org_evil' }).set('Idempotency-Key', 'prod-key-0001');
    expect(created.status).toBe(201);
    valid('ProviderApplication', created.body);
    expect(created.body.orgRef).toBe('org_alpha'); // a body orgRef is ignored
    const id = created.body.applicationId as string;
    const replay = await signed('POST', BASE, 'org_alpha', BODY).set('Idempotency-Key', 'prod-key-0001');
    expect(replay.status).toBe(200); valid('ProviderApplication', replay.body); expect(replay.body.applicationId).toBe(id);
    const got = await signed('GET', `${BASE}/${id}`, 'org_alpha').expect(200); valid('ProviderApplication', got.body);
    const ev = await signed('POST', `${BASE}/${id}/tasks/national_id/evidence`, 'org_alpha', { evidenceRef: 'obj://synthetic/nid' }).expect(200); valid('ProviderApplication', ev.body);
    const sub = await signed('POST', `${BASE}/${id}/submit`, 'org_alpha').expect(200); valid('ProviderApplication', sub.body); expect(sub.body.status).toBe('SUBMITTED');
    const gates = await signed('GET', `${BASE}/${id}/activation-gates`, 'org_alpha').expect(200); valid('ActivationDecision', gates.body);
    // the lifecycle event says the PARTNER acted
    const evt = await c.prisma.outboxEvent.findFirst({ where: { type: 'ProviderApplicationStatusChanged', aggregateId: id }, orderBy: { createdAt: 'desc' } });
    expect((evt!.payload as any).actor).toMatchObject({ type: 'PARTNER' });
  });

  it('another organisation sees 404; an unsigned request is 401; a product can never verify a task', async () => {
    const id = (await signed('POST', BASE, 'org_alpha', BODY).set('Idempotency-Key', 'prod-key-0002').expect(201)).body.applicationId as string;
    await signed('GET', `${BASE}/${id}`, 'org_beta').expect(404);
    await signed('POST', `${BASE}/${id}/submit`, 'org_beta').expect(404);
    await c.http().get(`${BASE}/${id}`).expect(401);
    await signed('POST', `${BASE}/${id}/tasks/national_id/decision`, 'org_alpha', { decision: 'VERIFIED' }).expect(404); // no such product route
  });
});
