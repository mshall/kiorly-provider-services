import { verifyControlPlaneRequest } from '@kiorly/contracts';
import { dentalPlaneConfig, dentalServicePlane } from './dental-service-plane';
import { MarketplaceDentalBackend } from './marketplace-dental-backend';
import { dentalOfferings } from './dental-site-offerings';

const cfg = { baseUrl: 'https://dental.test.example', productKey: 'site-key-1', secret: 's'.repeat(48) };
const t = { orgRef: 'org-a', branchIds: ['b1'] };
const reply = (status: number, body: unknown) => jest.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
const plane = (f: jest.Mock) => dentalServicePlane({ ...cfg, fetch: f as unknown as typeof fetch });
const facts = { branches: [], team: [], services: [], paymentOptions: [], facilityAssetIds: [], planPolicy: {} };

describe('V6-B06 Dental website door client', () => {
  it('is off unless all three settings are present and the address is https', () => {
    const env = { DENTAL_SITE_API_BASE_URL: cfg.baseUrl, DENTAL_SITE_CLIENT_KEY: cfg.productKey, DENTAL_SITE_CLIENT_SECRET: cfg.secret };
    expect(dentalPlaneConfig(env)).not.toBeNull();
    for (const k of Object.keys(env)) expect(dentalPlaneConfig({ ...env, [k]: undefined })).toBeNull();
    expect(dentalPlaneConfig({ ...env, DENTAL_SITE_API_BASE_URL: 'http://dental.example' })).toBeNull();
    expect(dentalPlaneConfig({ ...env, DENTAL_SITE_CLIENT_SECRET: 'short' })).toBeNull();
  });

  it('signs each call, names the practice and branches, and never sends the secret', async () => {
    const f = reply(200, facts);
    await plane(f).facility(t);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe('https://dental.test.example/v1/site-service/facility');
    expect(JSON.parse(init.body as string)).toEqual({ orgRef: 'org-a', branchIds: ['b1'] });
    expect(JSON.stringify(init.headers)).not.toContain(cfg.secret);
    expect(verifyControlPlaneRequest({ headers: init.headers, method: 'POST', path: '/v1/site-service/facility', body: init.body as string, secret: cfg.secret }).ok).toBe(true);
  });

  it('never calls with an empty branch list', async () => {
    const f = reply(200, facts);
    await expect(plane(f).facility({ orgRef: 'org-a', branchIds: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    [409, { code: 'SLOT_UNAVAILABLE' }, 'SLOT_TAKEN'], [404, { code: 'NOT_FOUND' }, 'NOT_FOUND'], [409, { code: 'INVALID_TRANSITION' }, 'REFUSED'],
    [401, { code: 'UNAUTHENTICATED' }, 'UNAVAILABLE'], [500, { code: 'X', message: 'internal detail' }, 'UNAVAILABLE'], [200, 'not json', 'UNAVAILABLE'], [200, { nothing: true }, 'UNAVAILABLE'],
  ])('fails closed on %s %j', async (status, body, code) => {
    const err = await plane(reply(status as number, body)).confirm(t, 'r1').catch((e: unknown) => e);
    expect(err).toMatchObject({ code });
    expect((err as Error).message).not.toContain('internal detail');
  });

  it('unreachable practice and an unknown appointment', async () => {
    await expect(plane(jest.fn(async () => { throw new Error('ECONNREFUSED'); })).facility(t)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(plane(reply(404, { code: 'NOT_FOUND' })).appointment(t, 'r1')).resolves.toBeNull();
  });

  it('without the door the backend stays NOT_WIRED and lists nothing; with it, a refused practice lists nothing', async () => {
    const bare = new MarketplaceDentalBackend({} as never, {} as never, {} as never);
    await expect(bare.facility(t)).rejects.toMatchObject({ code: 'NOT_WIRED' });
    await expect(bare.resources(t, 'b1', new Date(), new Date())).rejects.toMatchObject({ code: 'NOT_WIRED' });
    const site = { siteId: 's1', organizationId: 'o1', branchId: null };
    const scoped = (b: MarketplaceDentalBackend) => ({ scope: async () => t, facility: (x: typeof t) => b.facility(x) });
    await expect(dentalOfferings(scoped(bare), site)).resolves.toEqual([]);
    const refused = new MarketplaceDentalBackend({} as never, {} as never, {} as never, plane(reply(404, { code: 'NOT_FOUND' })));
    await expect(dentalOfferings(scoped(refused), site)).resolves.toEqual([]);
  });

  it('deposits, consents, images and plan decisions stay NOT_WIRED even with the door', async () => {
    const b = new MarketplaceDentalBackend({} as never, {} as never, {} as never, plane(reply(200, {})));
    for (const f of [() => b.depositCheckout(), () => b.refundDeposit(), () => b.consents(), () => b.images(), () => b.decidePlan()]) await expect(async () => f()).rejects.toMatchObject({ code: 'NOT_WIRED' });
  });
});
