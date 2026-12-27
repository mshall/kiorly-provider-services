import { createCtx, TestCtx } from './harness';
import { ProviderDomainsService } from '../src/provider-domains/provider-domains-public';
import { ProductBindingRegistry, PractitionerGateToken, type PractitionerGate } from '../src/provider-sites/provider-sites-public';
import { MyWebsiteStoreToken } from '../src/provider-sites/my-website/ports';
import type { MyWebsiteStore } from '../src/provider-sites/my-website/store.port';
import { PrismaGovernanceStore } from '../src/provider-sites/governance/prisma-store';
import { GovernanceConflictError } from '../src/provider-sites/governance/store.port';
import type { Affiliation } from '../src/provider-sites/governance/rules-core';

/** V6 B14 and B15 on the real application graph and database. Synthetic data only. */
const BASE = '/api/v1/provider/my-website/sites';

describe('site publishing rights and practitioner affiliation (real application)', () => {
  let c: TestCtx;
  let siteId: string;
  const before = process.env.PROVIDER_SITES_ENABLED;
  const record: Affiliation = { organizationId: 'org_%', branchId: null, ref: 'cl-doc', product: 'CLINIC', label: { en: 'Dr Sample' }, status: 'PENDING', requestedBy: 'u1', decidedBy: null, version: 1, updatedAt: '2026-12-24T10:00:00.000Z' };
  beforeAll(async () => {
    c = await createCtx();
    ({ site: { siteId } } = await c.get(ProviderDomainsService).provisionSite({ sub: 'u-gov', organizationIds: ['org-gov'], ops: false }, { organizationId: 'org-gov', market: 'EG', branchId: null, slug: 'gov-sample' }));
    await c.app.get<MyWebsiteStore>(MyWebsiteStoreToken).putGrant({ siteId, sub: 'gov-author', roles: ['AUTHOR'], branchIds: [], grantedBy: 'u-gov' });
    c.get(ProductBindingRegistry).register({ product: 'CLINIC', entitledModules: async () => [], offerings: async () => [{ ref: 'cl-doc', product: 'CLINIC', kind: 'PRACTITIONER', label: { en: 'Dr Sample' } }] });
  });
  afterAll(async () => { if (before === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = before; await c.app.close(); });

  it('stores records per organisation under an optimistic version', async () => {
    const store = new PrismaGovernanceStore(c.prisma as never);
    await store.saveAffiliation(record, null);
    await expect(store.saveAffiliation(record, null)).rejects.toBeInstanceOf(GovernanceConflictError);
    await store.saveAffiliation({ ...record, status: 'APPROVED', version: 2 }, 1);
    await expect(store.saveAffiliation({ ...record, status: 'REJECTED', version: 2 }, 1)).rejects.toBeInstanceOf(GovernanceConflictError);
    expect((await store.listAffiliations('org_%')).map((a) => a.status)).toEqual(['APPROVED']);
    expect(await store.listAffiliations('org_x')).toEqual([]);
    await store.putRight({ organizationId: 'org_%', branchId: null, sub: null, products: ['LAB'], updatedBy: 'u1' });
    expect(await store.listRights('org_%')).toHaveLength(1);
    expect(await store.listRights('org_x')).toEqual([]);
    expect(await store.removeRight('org_%', null, null)).toBe(true);
  });

  it('is closed while the switch is off and to signed-out, outsider and non-owner callers', async () => {
    delete process.env.PROVIDER_SITES_ENABLED;
    expect((await c.http().get(`${BASE}/${siteId}/practitioners`).set(await c.as('gov-author'))).body.code).toBe('FEATURE_DISABLED');
    process.env.PROVIDER_SITES_ENABLED = 'true';
    expect((await c.http().get(`${BASE}/${siteId}/publishing-rights`)).status).toBe(401);
    const outsider = await c.as('gov-outsider');
    for (const call of [
      c.http().get(`${BASE}/${siteId}/practitioners`), c.http().post(`${BASE}/${siteId}/practitioners/request`).send({ ref: 'cl-doc' }),
      c.http().post(`${BASE}/${siteId}/practitioners/decide`).send({ ref: 'cl-doc', decision: 'APPROVE', expectedVersion: 1 }),
      c.http().get(`${BASE}/${siteId}/publishing-rights`), c.http().post(`${BASE}/${siteId}/publishing-rights`).send({ scope: 'ORGANIZATION', products: [] }),
    ]) expect((await call.set(outsider)).status).toBe(404);
    const author = await c.as('gov-author');
    expect((await c.http().post(`${BASE}/${siteId}/practitioners/request`).set(author).send({ ref: 'cl-doc' })).body.status).toBe('PENDING');
    expect((await c.http().post(`${BASE}/${siteId}/practitioners/decide`).set(author).send({ ref: 'cl-doc', decision: 'APPROVE', expectedVersion: 1 })).status).toBe(403);
    expect((await c.http().post(`${BASE}/${siteId}/publishing-rights`).set(author).send({ scope: 'ORGANIZATION', products: ['CLINIC'] })).status).toBe(403);
    // a request alone makes nothing public
    expect([...(await c.app.get<PractitionerGate>(PractitionerGateToken).approved({ organizationId: 'org-gov', branchId: null }, ['cl-doc']))]).toEqual([]);
  });
});
