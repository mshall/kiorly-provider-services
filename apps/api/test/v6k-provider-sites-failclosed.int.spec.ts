import { createCtx, TestCtx } from './harness';
import { ProviderDomainsService } from '../src/provider-domains/provider-domains-public';
import { AdapterGateway, ProductBindingRegistry } from '../src/provider-sites/provider-sites-public';
import { MyWebsiteStoreToken } from '../src/provider-sites/my-website/ports';
import type { MyWebsiteStore } from '../src/provider-sites/my-website/store.port';

/** V6-K (A01, A12): fail-closed checks on the real application graph. The denominator is fixed at the six products. Synthetic data only. */
const SIX = ['CLINIC', 'DENTAL', 'LAB', 'NURSING', 'PHARMACY', 'RADIOLOGY'];
const BASE = '/api/v1/provider/my-website';

describe('provider sites fail closed (real application)', () => {
  let c: TestCtx;
  let siteId: string;
  const before = process.env.PROVIDER_SITES_ENABLED;
  beforeAll(async () => {
    c = await createCtx();
    const domains = c.get(ProviderDomainsService);
    ({ site: { siteId } } = await domains.provisionSite({ sub: 'u-v6k', organizationIds: ['org-v6k'], ops: false }, { organizationId: 'org-v6k', market: 'EG', branchId: null, slug: 'v6k-sample' }));
    await c.app.get<MyWebsiteStore>(MyWebsiteStoreToken).putGrant({ siteId, sub: 'v6k-billing', roles: ['BILLING'], branchIds: [], grantedBy: 'u-v6k' });
  });
  afterEach(() => { if (before === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = before; });
  afterAll(async () => { await c.app.close(); });

  it('registers an adapter and a product binding for each of the six products, no more and no fewer', () => {
    const gateway = c.get(AdapterGateway);
    expect(SIX.filter((p) => gateway.has(p as never))).toEqual(SIX);
    expect(c.get(ProductBindingRegistry).list().map((b) => b.product).sort()).toEqual(SIX);
  });

  it('refuses every website call while the switch is off, even for a member', async () => {
    delete process.env.PROVIDER_SITES_ENABLED;
    const res = await c.http().get(`${BASE}/sites/${siteId}`).set(await c.as('v6k-billing'));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FEATURE_DISABLED');
  });

  it('answers an outsider like a missing site on every direct API call', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const auth = await c.as('v6k-outsider');
    const calls = [
      c.http().get(`${BASE}/sites/${siteId}`), c.http().get(`${BASE}/sites/${siteId}/history`),
      c.http().post(`${BASE}/sites/${siteId}/draft`).send({ product: 'CLINIC' }), c.http().post(`${BASE}/sites/${siteId}/publish`).send({ revisionId: 'r', publishKey: 'k' }),
      c.http().post(`${BASE}/sites/${siteId}/rollback`).send({ toNumber: 1, publishKey: 'k' }), c.http().post(`${BASE}/sites/${siteId}/unpublish`).send({}),
    ];
    for (const call of calls) {
      const res = await call.set(auth);
      expect([res.status, res.body.code]).toEqual([404, 'SITE_NOT_FOUND']);
    }
  });

  it('requires sign-in and denies a restricted role the write', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    expect((await c.http().post(`${BASE}/sites/${siteId}/unpublish`).send({})).status).toBe(401);
    const auth = await c.as('v6k-billing');
    expect((await c.http().get(`${BASE}/sites/${siteId}`).set(auth)).status).toBe(200);
    expect((await c.http().post(`${BASE}/sites/${siteId}/draft`).set(auth).send({})).status).toBe(403);
    expect((await c.http().post(`${BASE}/sites/${siteId}/unpublish`).set(auth).send({})).status).toBe(403);
    expect((await c.http().get(`${BASE}/sites/${siteId}/draft`).set(auth)).body.draft).toBeNull();
  });
});
