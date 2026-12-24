/** V6-B05: Nursing requests in the staff worklist, with the production wiring of both modules. Only the registry's answer is a fake: a table of who holds SCHEDULE where. */
import { buildNursing, BRANCH_SITE, SITE, SITE_B, provider, staffRec } from '../provider-site-nursing/nursing-site.testkit';
import { refOf } from '../provider-site-nursing/nursing-site-core';
import { NursingStaffAuthToken, ProviderSiteNursingModule } from '../provider-site-nursing/provider-site-nursing.module';
import type { SiteScope, StaffAuthPort } from '../provider-site-nursing/nursing-site.ports';
import { ProviderSiteWorklistModule } from './worklist.module';
import { SiteWorklistGuard } from './worklist.controller';
import { SiteWorklistService } from './worklist.service';

type Factory = { provide?: unknown; useFactory?: (...a: unknown[]) => unknown };
const factoryOf = (module: object, token: unknown) => (Reflect.getMetadata('providers', module) as Factory[]).find((p) => p.provide === token)!.useFactory!;

/** `held`: `sub|org` = organisation-wide SCHEDULE, `sub|org|branch` = that branch only. */
async function world(site: SiteScope = SITE) {
  const r = buildNursing();
  if (site.branchId) r.backend.providers.push(provider({ providerId: 'prv-br' }, site.organizationId, site.branchId));
  const held = new Set<string>(['disp|org-n1', 'other-org|org-n2', 'giza|org-n1|br-giza', 'dokki|org-n1|br-dokki']);
  const asked: string[] = [];
  const identity = {
    authorize: async (_db: unknown, sub: string, permission: string, c: { organizationId: string; branchId?: string }) => {
      asked.push(permission);
      return { allowed: permission === 'SCHEDULE' && (held.has(`${sub}|${c.organizationId}`) || (!!c.branchId && held.has(`${sub}|${c.organizationId}|${c.branchId}`))) };
    },
  };
  const port = factoryOf(ProviderSiteNursingModule, NursingStaffAuthToken)({}, identity) as StaffAuthPort;
  r.deps.staffAuth = port;
  const events: unknown[] = [];
  const idle = { staffList: async () => [], staffGet: async () => null, centreBranch: async () => null };
  const registry = { listSitesByOrganization: async (o: string) => (o === site.organizationId ? [site] : []), getSite: async (id: string) => (id === site.siteId ? site : null) };
  const began = new Set<string>();
  const list = factoryOf(ProviderSiteWorklistModule, SiteWorklistService)({}, identity, registry, { addEvent: async (e: unknown) => void events.push(e) }, idle, idle, idle, idle, idle, r.svc) as SiteWorklistService;
  (list as unknown as { d: { ledger: unknown } }).d.ledger = {
    begin: async (i: { key: string }) => (began.has(i.key) ? 'REPLAY' : (began.add(i.key), 'NEW')), done: async () => undefined, abandon: async () => undefined, lock: async () => true, unlock: async () => undefined,
  };
  const ctx = (key?: string) => r.ctx({ guest: 'sess-b05', site, ...(key ? { idempotencyKey: key } : {}) });
  const providerId = site.branchId ? 'prv-br' : 'prv-1';
  const q = await r.svc.quote(ctx(), { serviceRefs: [refOf({ kind: 'SERVICE', providerId, typeId: 'inj' })], district: 'nasr-city', visits: 1, perWeek: 1 });
  const a = await r.svc.request(ctx('b05-request'), { quoteId: q.quoteId, contact: { name: 'Test Patient', phone: '+201000000001' }, payload: { consent: true, careNeed: 'INJECTION', preferredFrom: '2027-01-04T08:00:00.000Z', preferredTo: '2027-01-04T12:00:00.000Z' } });
  const act = (sub: string, action: string, key = `key-${action}-${sub}`) => list.act(sub, { product: 'NURSING', siteId: site.siteId, requestId: a.requestId, action, idempotencyKey: key });
  const stored = async () => (await r.store.getRequest(site.siteId, a.requestId))!.journey.request;
  return { r, held, asked, list, port, events, act, stored, requestId: a.requestId };
}
const rows = async (w: Awaited<ReturnType<typeof world>>, sub: string, organizationId = 'org-n1') => (await w.list.list(sub, { organizationId, product: 'NURSING' })).items;

describe('V6-B05: nursing staff see and act on website requests', () => {
  it('a dispatcher sees the request without any personal or care detail, takes it into review, then declines it', async () => {
    const w = await world();
    const [row] = await rows(w, 'disp');
    expect(row).toMatchObject({ requestId: w.requestId, product: 'NURSING', request: 'RECEIVED', actions: ['START_REVIEW', 'DECLINE'] });
    expect(JSON.stringify(row)).not.toMatch(/Test Patient|201000000001|INJECTION|nasr-city/);
    expect((await w.act('disp', 'START_REVIEW')).item).toMatchObject({ request: 'UNDER_REVIEW', actions: ['DECLINE'] });
    expect((await w.act('disp', 'DECLINE')).item).toMatchObject({ request: 'DECLINED', actions: [] });
    expect(await rows(w, 'disp')).toHaveLength(1); // a closed request stays listed
    expect(new Set(w.asked)).toEqual(new Set(['SCHEDULE']));
  });

  it('CONFIRM and CANCEL are never offered or applied', async () => {
    const w = await world();
    for (const action of ['CONFIRM', 'CANCEL']) await expect(w.act('disp', action)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(await w.stored()).toBe('RECEIVED');
  });

  it('an assigned visit takes the actions away', async () => {
    const w = await world();
    const scope = SITE;
    await w.r.svc.upsertStaff('disp', scope, staffRec('st-1', 'prv-1'));
    await w.r.store.updateRequest(w.requestId, (await w.r.store.getRequest(scope.siteId, w.requestId))!.version, { eligibility: 'ELIGIBLE' });
    await w.r.svc.assign('disp', scope, w.requestId, { seq: 1, staffId: 'st-1', startsAt: '2027-01-04T08:00:00.000Z' }, 'op-1');
    expect((await rows(w, 'disp'))[0]!.actions).toEqual([]);
    await expect(w.act('disp', 'DECLINE')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it.each([
    ['anonymous', ''],
    ['a guest of the website', 'guest:abc'],
    ['an account with no role (website roles, VIEW_ORG or MANAGE_STAFF are not SCHEDULE)', 'publisher'],
    ['a dispatcher of another tenant', 'other-org'],
  ])('%s sees nothing and changes nothing', async (_name, sub) => {
    const w = await world();
    await expect(rows(w, sub)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(w.act(sub, 'DECLINE', 'key-denied-1')).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    expect([await w.stored(), w.events]).toEqual(['RECEIVED', []]);
    expect((await w.port.rolesOf(sub, SITE)).roles.size).toBe(0);
  });

  it('another tenant cannot reach the request through its own organisation', async () => {
    const w = await world();
    expect(await rows(w, 'other-org', SITE_B.organizationId)).toEqual([]);
  });

  it('branch isolation: only the branch of the request', async () => {
    const w = await world(BRANCH_SITE);
    await expect(rows(w, 'dokki')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(w.act('dokki', 'DECLINE')).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    expect(await w.stored()).toBe('RECEIVED');
    expect(await rows(w, 'giza')).toHaveLength(1);
  });

  it('a branch grant does not open an organisation-wide site', async () => {
    const w = await world();
    await expect(rows(w, 'giza')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a revoked grant applies to the very next call', async () => {
    const w = await world();
    expect(await rows(w, 'disp')).toHaveLength(1);
    w.held.delete('disp|org-n1');
    await expect(w.act('disp', 'DECLINE')).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
  });

  it('the port alone closes the Nursing inbox: worklist permission without the port shows and changes nothing', async () => {
    const w = await world();
    w.r.deps.staffAuth = { rolesOf: async () => ({ roles: new Set<'DISPATCHER' | 'NURSE'>(), staffId: null, branchIds: null }) };
    expect(await rows(w, 'disp')).toEqual([]);
    await expect(w.act('disp', 'DECLINE')).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    expect(await w.stored()).toBe('RECEIVED');
  });

  it('a dispatcher is not a nurse: no visit step is allowed, and a failing registry denies', async () => {
    const w = await world();
    expect([...(await w.port.rolesOf('disp', SITE)).roles]).toEqual(['DISPATCHER']);
    await expect(w.r.svc.accept('disp', SITE, 'nsv_any', 'op')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const broken = factoryOf(ProviderSiteNursingModule, NursingStaffAuthToken)({}, { authorize: async () => { throw new Error('down'); } }) as StaffAuthPort;
    expect((await broken.rolesOf('disp', SITE)).roles.size).toBe(0);
  });

  it('switch off (the code default): the worklist route refuses', () => {
    const before = process.env.PROVIDER_SITES_ENABLED;
    delete process.env.PROVIDER_SITES_ENABLED;
    try { expect(() => new SiteWorklistGuard().canActivate()).toThrow(/not enabled/); } finally { if (before !== undefined) process.env.PROVIDER_SITES_ENABLED = before; }
  });
});
