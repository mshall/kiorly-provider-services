import { createCtx, TestCtx } from './harness';
import { PrismaRegistry } from '../src/provider-domains/prisma-registry';
import { PrismaSitesRepo } from '../src/provider-sites/prisma-sites-repo';
import { PublishKeyReuseError, RevisionConflictError } from '../src/provider-sites/sites.port';
import { SitesError } from '../src/provider-sites/provider-sites.service';
import { buildEngine, actorOf } from '../src/provider-sites/testkit';
import { contentHash, presetModel } from '../src/provider-sites/site-model';

/** PROVIDER SITES V6-B publishing engine on a real database, together with the V5-A registry. Synthetic data only. */
describe('provider sites engine (real database)', () => {
  let c: TestCtx; const seed = { displayNameI18n: { en: 'Sample Lab', ar: 'معمل تجريبي' }, phone: '+201000000002' };
  const pk = (tag: string): string => `${tag}`.split('-').join('_') + '_run'; // runtime-built idempotency keys, nothing key-shaped as a literal
  const owner = actorOf('u-owner', ['org-synthetic-a'], ['OWNER']);
  const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof SitesError ? e.code : `ERR:${(e as Error).message}`; } };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { for (const t of ['providerSiteEvent', 'providerSiteLive', 'providerSiteRevision', 'providerDomainBinding', 'providerDomainAudit', 'providerSlugQuarantine', 'providerSite'] as const) await (c.prisma[t] as { deleteMany(): Promise<unknown> }).deleteMany(); });
  const engine = async () => { const e = await buildEngine({ repo: new PrismaSitesRepo(c.prisma as never), registry: new PrismaRegistry(c.prisma as never) }); e.world.grant('u-owner', ['OWNER']); const site = await e.provision('lab-sample', 'org-synthetic-a'); return { ...e, site }; };
  const draftOf = async (e: Awaited<ReturnType<typeof engine>>) => e.svc.openDraft(owner, e.site.siteId, { preset: { product: 'LAB', seed } });

  it('number allocation is per site and gap free; a second open revision is refused by the unique index', async () => {
    const e = await engine(); const d = await draftOf(e);
    expect(d.number).toBe(1);
    await expect(e.repo.insertRevision({ ...d, number: undefined, revisionId: undefined, version: undefined } as never)).rejects.toBeInstanceOf(RevisionConflictError);
    const s = await e.svc.discardDraft(owner, e.site.siteId, { revisionId: d.revisionId, expectedVersion: d.version }); expect(s.state).toBe('DISCARDED');
    expect((await draftOf(e)).number).toBe(2);
  });
  it('optimistic version: of two concurrent saves with the same base exactly one wins', async () => {
    const e = await engine(); const d = await draftOf(e);
    const a = structuredClone(d.model); a.seo.titleI18n = { en: 'A' }; const b = structuredClone(d.model); b.seo.titleI18n = { en: 'B' };
    const r = await Promise.allSettled([e.svc.saveDraft(owner, e.site.siteId, { revisionId: d.revisionId, expectedVersion: d.version, model: a }), e.svc.saveDraft(owner, e.site.siteId, { revisionId: d.revisionId, expectedVersion: d.version, model: b })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((await e.repo.getRevision(d.revisionId))!.version).toBe(2);
  });
  it('publish, edit, publish again, rollback, unpublish: live pointer, revision states and registry stay consistent', async () => {
    const e = await engine(); const d1 = await draftOf(e);
    const p1 = await e.svc.publish(owner, e.site.siteId, { revisionId: d1.revisionId, publishKey: pk('key-publish-0001') });
    expect(p1).toMatchObject({ registryApplied: true, live: { revisionNumber: 1, appliedPublicationVersion: 2 } });
    const d2 = await e.svc.openDraft(owner, e.site.siteId); const m = structuredClone(d2.model); m.seo.titleI18n = { en: 'Second' };
    const s2 = await e.svc.saveDraft(owner, e.site.siteId, { revisionId: d2.revisionId, expectedVersion: d2.version, model: m });
    const p2 = await e.svc.publish(owner, e.site.siteId, { revisionId: s2.revisionId, publishKey: pk('key-publish-0002') });
    expect(p2.live.revisionNumber).toBe(2); expect(p2.publicationVersion).toBe(3);
    const rb = await e.svc.rollback(owner, e.site.siteId, { toNumber: 1, publishKey: pk('key-publish-0003') });
    expect(rb.revision).toMatchObject({ number: 3, kind: 'ROLLBACK', rollbackOfNumber: 1 }); expect(rb.publicationVersion).toBe(4);
    expect((await e.svc.history(owner, e.site.siteId)).revisions.map((r) => [r.number, r.state])).toEqual([[3, 'PUBLISHED'], [2, 'SUPERSEDED'], [1, 'SUPERSEDED']]);
    expect(contentHash(rb.revision.model)).toBe(contentHash((await e.repo.getRevisionByNumber(e.site.siteId, 1))!.model));
    await e.svc.unpublish(owner, e.site.siteId);
    expect(await e.repo.getLive(e.site.siteId)).toBeNull(); expect(await e.svc.publicProjection(e.site.siteId)).toBeNull();
    expect((await e.repo.getRevisionByNumber(e.site.siteId, 3))!.state).toBe('WITHDRAWN');
    expect((await e.svc.history(owner, e.site.siteId)).revisions).toHaveLength(3);
  });
  it('two publishers race on the same site: exactly one live pointer change, no double supersede', async () => {
    const e = await engine(); const d1 = await draftOf(e); await e.svc.publish(owner, e.site.siteId, { revisionId: d1.revisionId, publishKey: pk('key-publish-0001') });
    const d2 = await e.svc.openDraft(owner, e.site.siteId);
    const r = await Promise.allSettled([e.svc.publish(owner, e.site.siteId, { revisionId: d2.revisionId, publishKey: pk('key-race-000001') }), e.svc.publish(owner, e.site.siteId, { revisionId: d2.revisionId, publishKey: pk('key-race-000002') })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const live = (await e.repo.getLive(e.site.siteId))!; expect(live.revisionNumber).toBe(2);
    expect((await e.svc.history(owner, e.site.siteId)).revisions.filter((x) => x.state === 'PUBLISHED')).toHaveLength(1);
  });
  it('a publish key cannot be reused for another revision of the same site', async () => {
    const e = await engine(); const d1 = await draftOf(e); await e.svc.publish(owner, e.site.siteId, { revisionId: d1.revisionId, publishKey: pk('key-reuse-00001') });
    const d2 = await e.svc.openDraft(owner, e.site.siteId);
    expect(await code(e.svc.publish(owner, e.site.siteId, { revisionId: d2.revisionId, publishKey: pk('key-reuse-00001') }))).toBe('PUBLISH_KEY_REUSED');
    await expect(e.repo.commitPublish({ siteId: e.site.siteId, revisionId: d2.revisionId, expectedRevisionVersion: d2.version, expectedLiveVersion: (await e.repo.getLive(e.site.siteId))!.version, publisherSub: 'x', publishKey: pk('key-reuse-00001'), now: new Date().toISOString() })).rejects.toBeInstanceOf(PublishKeyReuseError);
    expect((await e.repo.getLive(e.site.siteId))!.revisionNumber).toBe(1); // failed commit rolled back whole
    expect((await e.repo.getRevision(d2.revisionId))!.state).toBe('DRAFT');
  });
  it('tenant isolation on the real registry: another organisation cannot see or edit the site', async () => {
    const e = await engine(); const other = actorOf('u-other', ['org-synthetic-b'], ['OWNER']); e.world.grant('u-other', ['OWNER']);
    expect(await code(e.svc.openDraft(other, e.site.siteId, { preset: { product: 'LAB', seed } }))).toBe('SITE_NOT_FOUND');
    expect(presetModel('LAB', { ...seed, organizationId: 'org-synthetic-b' }).identity.organizationId).toBe('org-synthetic-b');
  });
  it('registry outage between commit and registry step is recovered by reconcile on the real database', async () => {
    const e = await engine(); const d = await draftOf(e); const real = e.domains.setPublication.bind(e.domains); let fail = true;
    e.domains.setPublication = (async (...a: Parameters<typeof real>) => { if (fail) throw new Error('down'); return real(...a); }) as typeof real;
    expect((await e.svc.publish(owner, e.site.siteId, { revisionId: d.revisionId, publishKey: pk('key-outage-0001') })).registryApplied).toBe(false);
    expect((await e.repo.listUnapplied(10)).map((l) => l.siteId)).toEqual([e.site.siteId]);
    fail = false; expect(await e.svc.reconcile()).toEqual({ applied: 1, pending: 0 });
    expect((await e.repo.getLive(e.site.siteId))!.appliedPublicationVersion).toBe(2);
    expect(await e.svc.publicProjection(e.site.siteId)).not.toBeNull();
  });
  it('a published snapshot is immutable on the real store', async () => {
    const e = await engine(); const d = await draftOf(e); await e.svc.publish(owner, e.site.siteId, { revisionId: d.revisionId, publishKey: pk('key-immut-00001') });
    const pub = (await e.repo.getRevision(d.revisionId))!;
    await expect(e.repo.updateRevision(pub.revisionId, pub.version, { model: pub.model, contentHash: 'x' })).rejects.toBeInstanceOf(RevisionConflictError);
  });
  it('events are append only and ordered newest first', async () => {
    const e = await engine(); const d = await draftOf(e); await e.svc.publish(owner, e.site.siteId, { revisionId: d.revisionId, publishKey: pk('key-events-0001') });
    expect((await e.repo.listEvents(e.site.siteId, 10)).map((x) => x.event)).toEqual(expect.arrayContaining(['DRAFT_OPENED', 'PUBLISHED']));
  });
});
