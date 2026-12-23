import { createCtx, TestCtx } from './harness';
import { PrismaRegistry } from '../src/provider-domains/prisma-registry';
import { PrismaSitesRepo } from '../src/provider-sites/prisma-sites-repo';
import { actorOf, buildEngine } from '../src/provider-sites/testkit';
import { ProviderDomainsService } from '../src/provider-domains/provider-domains-public';
import { INGRESS_HEADERS, signIngress } from '../src/provider-domains/resolver-core';

/** V6 B01 on the real application graph: the switch, the signed edge, the body cap and the absent payment route. Synthetic data only. */
const BASE = '/api/v1/public/provider-sites/journey';

describe('public patient journey API fails closed (real application)', () => {
  let c: TestCtx;
  const before = { on: process.env.PROVIDER_SITES_ENABLED };
  // synthetic ingress settings, read when the application graph is built
  const env = { PROVIDER_SITE_ZONES: 'sites.test', PROVIDER_SITE_INCLUDED_ZONE: 'sites.test', PROVIDER_SITE_INGRESS_SECRETS: 'v6b01-synthetic-ingress' };
  beforeAll(async () => { Object.assign(process.env, env); c = await createCtx(); });
  afterEach(() => { if (before.on === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = before.on; });
  afterAll(async () => { await c.app.close(); for (const k of Object.keys(env)) delete process.env[k]; });

  const routes = () => [
    c.http().get(BASE), c.http().post(`${BASE}/session`), c.http().post(`${BASE}/clinic/catalog`).send({}), c.http().post(`${BASE}/clinic/service`).send({}),
    c.http().post(`${BASE}/clinic/availability`).send({}), c.http().post(`${BASE}/clinic/quote`).send({}), c.http().post(`${BASE}/clinic/requests`).send({}),
    c.http().get(`${BASE}/clinic/requests/abcd1234`), c.http().post(`${BASE}/clinic/requests/abcd1234/cancel`).send({}),
  ];

  it('every route answers FEATURE_DISABLED while the switch is off', async () => {
    delete process.env.PROVIDER_SITES_ENABLED;
    for (const call of routes()) {
      const r = await call;
      expect([r.status, r.body.code]).toEqual([403, 'FEATURE_DISABLED']);
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('with the switch on, unsigned, forged and Host-spoofed calls resolve to no tenant', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    for (const call of routes()) { const r = await call.set('host', 'someone.example'); expect([r.status, r.body.code]).toEqual([404, 'SITE_NOT_AVAILABLE']); }
    const ts = Math.floor(Date.now() / 1000);
    const forged = await c.http().post(`${BASE}/session`).set({ [INGRESS_HEADERS.host]: 'someone.example', [INGRESS_HEADERS.id]: 'x', [INGRESS_HEADERS.ts]: String(ts), [INGRESS_HEADERS.sig]: signIngress('wrong', 'someone.example', 'x', ts) });
    expect([forged.status, forged.body.code]).toEqual([404, 'SITE_NOT_AVAILABLE']);
    expect(c.get(ProviderDomainsService)).toBeDefined();
  });

  const edge = (host: string) => { const ts = Math.floor(Date.now() / 1000); return { [INGRESS_HEADERS.host]: host, [INGRESS_HEADERS.id]: 'edge-1', [INGRESS_HEADERS.ts]: String(ts), [INGRESS_HEADERS.sig]: signIngress(env.PROVIDER_SITE_INGRESS_SECRETS, host, 'edge-1', ts) }; };

  it('a signed edge reaches the published site and the real Clinic adapter; unselected products and foreign sessions stay closed', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const e = await buildEngine({ repo: new PrismaSitesRepo(c.prisma as never), registry: new PrismaRegistry(c.prisma as never) });
    e.world.grant('u-owner', ['OWNER']);
    const owner = actorOf('u-owner', ['org-v6b01'], ['OWNER']);
    const site = await e.provision('v6b01-sample', 'org-v6b01');
    const d = await e.svc.openDraft(owner, site.siteId, { preset: { product: 'CLINIC', seed: { displayNameI18n: { en: 'Sample Clinic', ar: 'عيادة تجريبية' } } } });
    await e.svc.publish(owner, site.siteId, { revisionId: d.revisionId, publishKey: 'v6b01_publish_1' });
    // server truth for the Clinic entitlement: a clinic is mapped to the organisation
    await c.prisma.identityMapping.create({ data: { entityType: 'ORGANIZATION', canonicalId: 'org-v6b01', originalCanonicalId: 'org-v6b01', product: 'KIORLY_CLINIC', localId: 'no-such-clinic', createdBy: 'v6b01' } });
    const host = (await c.prisma.providerDomainBinding.findFirstOrThrow({ where: { siteId: site.siteId } })).host;

    const caps = await c.http().get(BASE).set(edge(host));
    expect([caps.status, caps.body.products]).toEqual([200, [{ product: 'clinic', open: true }]]);
    const session = await c.http().post(`${BASE}/session`).set(edge(host));
    expect(session.status).toBe(200);
    const catalog = await c.http().post(`${BASE}/clinic/catalog`).set(edge(host)).send({});
    expect([catalog.status, catalog.body]).toEqual([200, { items: [], nextCursor: null }]);
    const lab = await c.http().post(`${BASE}/lab/catalog`).set(edge(host)).send({});
    expect([lab.status, lab.body.code]).toEqual([404, 'PRODUCT_NOT_AVAILABLE']);
    const unknown = await c.http().get(`${BASE}/clinic/requests/csr_unknown`).set(edge(host)).set('x-kiorly-guest-session', session.body.guestSession);
    expect([unknown.status, unknown.body.code]).toEqual([404, 'REQUEST_NOT_FOUND']);
  });

  it('caps the body and exposes no payment, confirm or portal route', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const big = await c.http().post(`${BASE}/clinic/catalog`).send({ search: 'x'.repeat(40_000) });
    expect(big.status).toBe(413);
    for (const p of ['payment', 'confirm', 'fulfillment', 'portal']) expect((await c.http().post(`${BASE}/clinic/requests/abcd1234/${p}`).send({})).status).toBe(404);
  });
});
