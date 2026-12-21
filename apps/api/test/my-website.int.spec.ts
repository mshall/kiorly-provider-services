import { createCtx, TestCtx } from './harness';
import { PrismaMyWebsiteStore } from '../src/provider-sites/my-website/prisma-store';
import { LaunchConflictError } from '../src/provider-sites/my-website/store.port';

/** V6-C My Website storage on a real database: role grants, per-site policy and quick-launch timing. Synthetic data only. */
describe('my website store (real database)', () => {
  let c: TestCtx; let store: PrismaMyWebsiteStore;
  beforeAll(async () => { c = await createCtx(); store = new PrismaMyWebsiteStore(c.prisma as never); });
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { for (const t of ['providerSiteRoleGrant', 'providerSiteSetting', 'providerSiteLaunchRun'] as const) await (c.prisma[t] as { deleteMany(): Promise<unknown> }).deleteMany(); });

  it('a grant is unique per site and member, drops unknown roles, and revocation removes it', async () => {
    await store.putGrant({ siteId: 's1', sub: 'u1', roles: ['AUTHOR', 'NOT_A_ROLE' as never], branchIds: [], grantedBy: 'u-owner' });
    const again = await store.putGrant({ siteId: 's1', sub: 'u1', roles: ['AUTHOR', 'PUBLISHER'], branchIds: [], grantedBy: 'u-owner' });
    expect(again.roles).toEqual(['AUTHOR', 'PUBLISHER']); expect(await store.listGrants('s1')).toHaveLength(1);
    expect(await store.removeGrant('s1', 'u1')).toBe(true); expect(await store.getGrant('s1', 'u1')).toBeNull(); expect(await store.removeGrant('s1', 'u1')).toBe(false);
  });
  it('the policy defaults to the small-practice setting and persists a change', async () => {
    expect((await store.getSettings('s1')).separationOfDuties).toBe(false);
    await store.putSettings({ siteId: 's1', separationOfDuties: true, updatedBy: 'u-owner' }); expect((await store.getSettings('s1')).separationOfDuties).toBe(true);
  });
  it('launch runs are updated under an optimistic version', async () => {
    const r = await store.insertRun({ siteId: 's1', organizationId: 'o1', actorSub: 'u1', product: 'CLINIC', cohort: 'AUTOMATION', state: 'IN_PROGRESS', startedAt: '2026-12-21T10:00:00.000Z', finishedAt: null, events: [{ at: '2026-12-21T10:00:00.000Z', step: 'PRESET', kind: 'ENTER' }] });
    const next = await store.updateRun(r.runId, r.version, { events: [...r.events, { at: '2026-12-21T10:00:05.000Z', step: 'PRESET', kind: 'COMPLETE' }] });
    expect(next.version).toBe(2); expect(next.events).toHaveLength(2);
    await expect(store.updateRun(r.runId, r.version, { state: 'ABANDONED' })).rejects.toBeInstanceOf(LaunchConflictError);
    expect((await store.listRuns('s1', 10))[0].runId).toBe(r.runId);
  });
});
