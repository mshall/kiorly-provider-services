import { CompositeContext, MediaConsentRegistry, ProductBindingRegistry } from '../provider-sites/provider-sites-public';
import { SitesError } from '../provider-sites/provider-sites.service';
import { actorOf, buildEngine } from '../provider-sites/testkit';
import { build } from './dental-site.testkit';

const seed = { displayNameI18n: { en: 'Sample Dental', ar: 'عيادة أسنان تجريبية' }, phone: '+201000000002' };
const owner = actorOf('u-owner', ['orgA'], ['OWNER']);
const pk = (n: number): string => `publish-key-${n}`;
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof SitesError ? e.code : `ERR:${(e as Error).message}`; } };

async function setup() {
  const d = build();
  const e = await buildEngine();
  const registry = new ProductBindingRegistry(); const consents = new MediaConsentRegistry();
  registry.register({ product: 'DENTAL', entitledModules: async () => ['dental.request'], offerings: async () => [] });
  consents.add(d.mediaPort);
  const ctx = new CompositeContext(registry, consents, { verifiedProfile: async () => ({ verified: true, displayNameI18n: seed.displayNameI18n, phone: seed.phone }) });
  e.world.publishContext = (s, m) => ctx.publishContext(s, m); // the engine now asks the real composite, not the fixture world
  const site = await e.provision(); e.world.grant('u-owner', ['OWNER']);
  await d.media.register({ organizationId: 'orgA', assetId: 'ba-1', kind: 'BEFORE_AFTER', subjectRef: 'pt-1', contentHash: 'h1', derivatives: [{ derivativeId: 'ba-1-thumb', kind: 'THUMBNAIL', cacheTags: ['cdn:ba-1-thumb'] }] });
  await d.media.review({ organizationId: 'orgA', assetId: 'ba-1', decision: 'APPROVE', reviewerSub: 'reviewer-1' });
  const withPhoto = async () => {
    const draft = await e.svc.openDraft(owner, site.siteId, { preset: { product: 'DENTAL', seed } });
    const m = structuredClone(draft.model); m.pages[0]!.sections[0]!.media = [{ mediaId: 'ba-1', consentRef: 'pub-1', altI18n: { en: 'Smile after treatment', ar: 'ابتسامة بعد العلاج' } }];
    return e.svc.saveDraft(owner, site.siteId, { revisionId: draft.revisionId, expectedVersion: draft.version, model: m });
  };
  return { d, e, site, withPhoto };
}
const photoLive = async (t: Awaited<ReturnType<typeof setup>>) => JSON.stringify(await t.e.svc.publicProjection(t.site.siteId)).includes('ba-1');

describe('V6-H before/after photos through the real publishing engine', () => {
  it('a photo with only treatment consent cannot be published; with an explicit publication right and an approved review it can', async () => {
    const t = await setup(); const rev = await t.withPhoto();
    await t.d.media.recordConsent({ organizationId: 'orgA', assetId: 'ba-1', kind: 'TREATMENT', consentId: 'treat-1' });
    expect(await code(t.e.svc.publish(owner, t.site.siteId, { revisionId: rev.revisionId, publishKey: pk(1) }))).toBe('PUBLISH_BLOCKED');
    await t.d.media.recordConsent({ organizationId: 'orgA', assetId: 'ba-1', kind: 'MEDIA_PUBLICATION', consentId: 'pub-1' });
    expect((await t.e.svc.publish(owner, t.site.siteId, { revisionId: rev.revisionId, publishKey: pk(2) })).revision.state).toBe('PUBLISHED');
    expect(await photoLive(t)).toBe(true);
  });
  it('permission withdrawn after a site rollback target was published: the rollback is blocked, the live site no longer shows the photo, and the purge covers derivatives and cache tags', async () => {
    const t = await setup(); await t.d.media.recordConsent({ organizationId: 'orgA', assetId: 'ba-1', kind: 'MEDIA_PUBLICATION', consentId: 'pub-1' });
    const r1 = await t.withPhoto(); await t.e.svc.publish(owner, t.site.siteId, { revisionId: r1.revisionId, publishKey: pk(1) });
    const d2 = await t.e.svc.openDraft(owner, t.site.siteId); const m2 = structuredClone(d2.model); m2.pages[0]!.sections[0]!.media = []; m2.seo.titleI18n = { en: 'v2' };
    const s2 = await t.e.svc.saveDraft(owner, t.site.siteId, { revisionId: d2.revisionId, expectedVersion: d2.version, model: m2 });
    await t.e.svc.publish(owner, t.site.siteId, { revisionId: s2.revisionId, publishKey: pk(2) });
    expect(await photoLive(t)).toBe(false);
    // the patient withdraws permission; later the practice tries to roll back to the revision that carried the photo
    t.d.purger.confirm = false; // the CDN has not confirmed yet
    const w = await t.d.media.withdraw({ organizationId: 'orgA', assetId: 'ba-1' });
    expect(w.alreadyWithdrawn).toBe(false);
    expect(await code(t.e.svc.rollback(owner, t.site.siteId, { toNumber: 1, publishKey: pk(3) }))).toBe('PUBLISH_BLOCKED');
    expect(await photoLive(t)).toBe(false);
    const job = (await t.d.store.listPurges('PENDING', 10)).find((j) => j.assetId === 'ba-1')!;
    expect(job.derivativeIds).toEqual(['ba-1-thumb']); expect(job.tags).toEqual(expect.arrayContaining(['cdn:ba-1-thumb', 'dental-media:ba-1']));
    expect((await t.d.media.withdraw({ organizationId: 'orgA', assetId: 'ba-1' })).alreadyWithdrawn).toBe(true);
    expect((await t.d.store.listPurges('PENDING', 10)).filter((j) => j.assetId === 'ba-1')).toHaveLength(1); // a repeat queues nothing new
    t.d.purger.confirm = true; await t.d.media.reconcilePurges();
    expect((await t.d.store.listPurges('PENDING', 10)).filter((j) => j.assetId === 'ba-1')).toHaveLength(0);
    expect(t.d.purger.calls.at(-1)).toMatchObject({ derivativeIds: ['ba-1-thumb'] });
  });
  it('withdrawal while the photo is live: the next public render drops it with no republish, and a fresh publish of the same revision is refused', async () => {
    const t = await setup(); await t.d.media.recordConsent({ organizationId: 'orgA', assetId: 'ba-1', kind: 'MEDIA_PUBLICATION', consentId: 'pub-1' });
    const r1 = await t.withPhoto(); await t.e.svc.publish(owner, t.site.siteId, { revisionId: r1.revisionId, publishKey: pk(1) });
    expect(await photoLive(t)).toBe(true);
    await t.d.media.withdraw({ organizationId: 'orgA', assetId: 'ba-1' });
    expect((await t.d.call({ siteId: 'site-a', organizationId: 'org-a', branchId: null }, 'PUBLIC_CATALOG', { kind: 'GUEST', sessionId: 's' } as never, { category: 'before_after' }) as { items: unknown[] }).items).toEqual([]);
    expect(await code(t.e.svc.publish(owner, t.site.siteId, { revisionId: r1.revisionId, publishKey: pk(9) }))).not.toBe('OK');
  });
  it('a replaced image needs a fresh review before it is shown again, and another practice\'s asset id is never consented', async () => {
    const t = await setup(); await t.d.media.recordConsent({ organizationId: 'orgA', assetId: 'ba-1', kind: 'MEDIA_PUBLICATION', consentId: 'pub-1' });
    const site = { organizationId: 'orgA', branchId: null };
    expect([...(await t.d.mediaPort.consentedMedia(site, ['ba-1']))]).toEqual(['ba-1']);
    await t.d.media.replaceContent({ organizationId: 'orgA', assetId: 'ba-1', contentHash: 'h2' });
    expect((await t.d.mediaPort.consentedMedia(site, ['ba-1'])).size).toBe(0);
    await t.d.media.review({ organizationId: 'orgA', assetId: 'ba-1', decision: 'APPROVE', reviewerSub: 'reviewer-2' });
    expect([...(await t.d.mediaPort.consentedMedia(site, ['ba-1']))]).toEqual(['ba-1']);
    expect((await t.d.mediaPort.consentedMedia({ organizationId: 'orgB', branchId: null }, ['ba-1'])).size).toBe(0);
  });
});
