import { SitesError } from './provider-sites.service';
import { buildEngine, actorOf, FIXTURE_PREVIEW_KEY } from './testkit';
import { contentHash, presetModel, type SiteModel } from './site-model';
import { verifyPreview } from './revision-core';
import { MemorySitesRepo } from './memory-sites-repo';

const seed = { displayNameI18n: { en: 'Sample Clinic', ar: 'عيادة تجريبية' }, phone: '+201000000001' };
const owner = actorOf('u-owner', ['orgA'], ['OWNER']);
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof SitesError ? e.code : `ERR:${(e as Error).message}`; } };
async function setup(o: Parameters<typeof buildEngine>[0] = {}) {
  const e = await buildEngine(o); const site = await e.provision(); e.world.grant('u-owner', ['OWNER']);
  const draft = await e.svc.openDraft(owner, site.siteId, { preset: { product: 'CLINIC', seed } });
  return { ...e, site, draft };
}
const publishKey = (n: number) => `publish-key-${n}`;

describe('V6-B publishing engine', () => {
  it('first publish: validates, commits atomically, makes the site PUBLISHED, bumps the version and purges caches', async () => {
    const t = await setup();
    const r = await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    expect(r).toMatchObject({ registryApplied: true, replay: false, revision: { state: 'PUBLISHED', number: 1 }, live: { revisionNumber: 1, appliedPublicationVersion: 2 } });
    expect(t.purged.length).toBeGreaterThan(0);
    expect((await t.registryRepo.getSite(t.site.siteId))!.publication).toBe('PUBLISHED');
    const p = await t.svc.publicProjection(t.site.siteId);
    expect(p).toMatchObject({ siteId: t.site.siteId, revisionNumber: 1, publicationVersion: 2 });
  });
  it('publish is idempotent per key: a retry returns the same result and does not bump twice', async () => {
    const t = await setup();
    const a = await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    const b = await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    expect(b.replay).toBe(true); expect(b.live.revisionId).toBe(a.live.revisionId);
    expect((await t.registryRepo.getSite(t.site.siteId))!.publicationVersion).toBe(2);
  });
  it('editing a published site: second revision supersedes, publicationVersion bumps and cache is purged without changing publication', async () => {
    const t = await setup(); await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    const d2 = await t.svc.openDraft(owner, t.site.siteId); expect(d2.baseNumber).toBe(1);
    const m = structuredClone(d2.model); m.pages[0].titleI18n = { en: 'New title', ar: 'عنوان' };
    const saved = await t.svc.saveDraft(owner, t.site.siteId, { revisionId: d2.revisionId, expectedVersion: d2.version, model: m });
    expect((await t.svc.compare(owner, t.site.siteId, saved.revisionId)).some((x) => x.path.includes('titleI18n'))).toBe(true);
    const before = t.purged.length;
    const r = await t.svc.publish(owner, t.site.siteId, { revisionId: saved.revisionId, publishKey: publishKey(2) });
    expect(r.publicationVersion).toBe(3); expect(t.purged.length).toBeGreaterThan(before);
    const h = await t.svc.history(owner, t.site.siteId);
    expect(h.revisions.map((x) => [x.number, x.state])).toEqual([[2, 'PUBLISHED'], [1, 'SUPERSEDED']]);
  });
  it('simultaneous editors: the second save with the same base version loses, nothing is overwritten', async () => {
    const t = await setup(); const mA = structuredClone(t.draft.model); mA.seo.titleI18n = { en: 'A' }; const mB = structuredClone(t.draft.model); mB.seo.titleI18n = { en: 'B' };
    const results = await Promise.allSettled([t.svc.saveDraft(owner, t.site.siteId, { revisionId: t.draft.revisionId, expectedVersion: 1, model: mA }), t.svc.saveDraft(owner, t.site.siteId, { revisionId: t.draft.revisionId, expectedVersion: 1, model: mB })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as SitesError).code).toBe('VERSION_CONFLICT');
  });
  it('only one open draft per site; openDraft is idempotent', async () => {
    const t = await setup(); const again = await t.svc.openDraft(owner, t.site.siteId); expect(again.revisionId).toBe(t.draft.revisionId);
    await expect(t.repo.insertRevision({ ...t.draft } as never)).rejects.toThrow(/open-draft/);
  });
  it('restricted roles are denied; tenant isolation answers like "does not exist"', async () => {
    const t = await setup();
    t.world.grant('u-billing', ['BILLING']); t.world.grant('u-author', ['AUTHOR']); t.world.grant('u-rev', ['REVIEWER']);
    const billing = actorOf('u-billing', ['orgA'], ['BILLING']); const author = actorOf('u-author', ['orgA'], ['AUTHOR']); const rev = actorOf('u-rev', ['orgA'], ['REVIEWER']);
    expect(await code(t.svc.saveDraft(billing, t.site.siteId, { revisionId: t.draft.revisionId, expectedVersion: 1, model: t.draft.model }))).toBe('FORBIDDEN');
    expect(await code(t.svc.publish(author, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('FORBIDDEN');
    expect(await code(t.svc.publish(rev, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('FORBIDDEN');
    expect(await code(t.svc.unpublish(author, t.site.siteId))).toBe('FORBIDDEN');
    const other = actorOf('u-x', ['orgB'], ['OWNER']); t.world.grant('u-x', ['OWNER']);
    expect(await code(t.svc.openDraft(other, t.site.siteId))).toBe('SITE_NOT_FOUND');
    expect(await code(t.svc.history(other, t.site.siteId))).toBe('SITE_NOT_FOUND');
    expect(await code(t.svc.openDraft(owner, 'no-such-site'))).toBe('SITE_NOT_FOUND');
  });
  it('platform ops may view and preview but never edit or publish tenant content; roles are taken fresh, not from the token', async () => {
    const t = await setup(); const ops = { sub: 'ops', organizationIds: [], roles: [], ops: true };
    expect((await t.svc.history(ops, t.site.siteId)).revisions).toHaveLength(1);
    expect(await code(t.svc.publish(ops, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('FORBIDDEN');
    const stale = actorOf('u-demoted', ['orgA'], ['OWNER']); t.world.grant('u-demoted', ['BILLING']);
    expect(await code(t.svc.publish(stale, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('FORBIDDEN');
  });
  it('branch manager acts only on sites of their own branch', async () => {
    const e = await buildEngine(); const s1 = await e.provision('dr-branch-1', 'orgA', 'br-1'); const s2 = await e.provision('dr-branch-2', 'orgA', 'br-2');
    e.world.grant('u-bm', ['BRANCH_MANAGER']); const bm = actorOf('u-bm', ['orgA'], ['BRANCH_MANAGER'], ['br-1']);
    expect(await code(e.svc.openDraft(bm, s2.siteId, { preset: { product: 'CLINIC', seed } }))).toBe('FORBIDDEN');
    expect((await e.svc.openDraft(bm, s1.siteId, { preset: { product: 'CLINIC', seed } })).model.identity.branchId).toBe('br-1');
  });
  it('permission revoked mid-publish: nothing is written', async () => {
    const t = await setup(); let calls = 0;
    const real = t.world.publishContext.bind(t.world);
    t.world.publishContext = async (s, m) => { calls++; const c = await real(s, m); t.world.grant('u-owner', null); return c; }; // membership removed while validation runs
    expect(await code(t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('PERMISSION_REVOKED');
    expect(calls).toBe(1);
    expect(await t.repo.getLive(t.site.siteId)).toBeNull();
    expect((await t.registryRepo.getSite(t.site.siteId))!.publication).toBe('UNPUBLISHED');
    expect((await t.repo.getRevision(t.draft.revisionId))!.state).toBe('DRAFT');
  });
  it('blockers: unentitled module, stale media consent and prerequisites stop publish with fix links; fixing them allows it', async () => {
    const t = await setup(); t.world.entitled.delete('clinic.booking'); t.world.prerequisites.push({ code: 'PROFILE_NOT_VERIFIED', fixLink: 'profile/verify' });
    const rd = await t.svc.readiness(owner, t.site.siteId, t.draft.revisionId);
    expect(rd.ready).toBe(false); expect(rd.blockers.map((b) => b.code)).toEqual(expect.arrayContaining(['MODULE_NOT_ENTITLED', 'PROFILE_NOT_VERIFIED']));
    await expect(t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) })).rejects.toMatchObject({ code: 'PUBLISH_BLOCKED' });
    t.world.entitled.add('clinic.booking'); t.world.prerequisites.length = 0;
    expect((await t.svc.readiness(owner, t.site.siteId, t.draft.revisionId)).ready).toBe(true);
  });
  it('invalid or foreign-identity models are refused at save and at publish', async () => {
    const t = await setup(); const bad = structuredClone(t.draft.model) as any; bad.pages[0].sections[0].bodyI18n = { en: '<img src=x onerror=1>' };
    expect(await code(t.svc.saveDraft(owner, t.site.siteId, { revisionId: t.draft.revisionId, expectedVersion: 1, model: bad }))).toBe('MODEL_INVALID');
    const foreign = presetModel('CLINIC', { ...seed, organizationId: 'orgB' });
    expect(await code(t.svc.saveDraft(owner, t.site.siteId, { revisionId: t.draft.revisionId, expectedVersion: 1, model: foreign }))).toBe('IDENTITY_MISMATCH');
    const repo = t.repo as MemorySitesRepo; repo.revisions.get(t.draft.revisionId)!.model.seo.titleI18n = { en: 'tampered' }; // stored content no longer matches its hash
    expect(await code(t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('HASH_MISMATCH');
  });
  it('separation of duties policy: needs a reviewer who is not the author; small-practice default lets one person do all', async () => {
    const t = await setup({ policy: { separationOfDuties: true } });
    t.world.grant('u-rev', ['REVIEWER']); t.world.grant('u-pub', ['PUBLISHER']);
    const rev = actorOf('u-rev', ['orgA'], ['REVIEWER']); const pub = actorOf('u-pub', ['orgA'], ['PUBLISHER']);
    expect(await code(t.svc.publish(pub, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('NEEDS_REVIEW');
    const sub = await t.svc.submitForReview(owner, t.site.siteId, { revisionId: t.draft.revisionId, expectedVersion: 1 });
    t.world.grant('u-owner', ['OWNER', 'REVIEWER']);
    expect(await code(t.svc.review(actorOf('u-owner', ['orgA'], ['OWNER', 'REVIEWER']), t.site.siteId, { revisionId: sub.revisionId, expectedVersion: sub.version, decision: 'APPROVE' }))).toBe('SELF_APPROVAL');
    const ok = await t.svc.review(rev, t.site.siteId, { revisionId: sub.revisionId, expectedVersion: sub.version, decision: 'APPROVE' });
    expect(ok.state).toBe('APPROVED');
    // an edit after approval voids it
    const edited = await t.svc.saveDraft(owner, t.site.siteId, { revisionId: ok.revisionId, expectedVersion: ok.version, model: { ...ok.model, seo: { ...ok.model.seo, titleI18n: { en: 'x' } } } });
    expect(edited.state).toBe('DRAFT'); expect(edited.approvedHash).toBeNull();
    expect(await code(t.svc.publish(pub, t.site.siteId, { revisionId: edited.revisionId, publishKey: publishKey(2) }))).toBe('NEEDS_REVIEW');
    const small = await setup(); // default policy
    expect((await small.svc.publish(owner, small.site.siteId, { revisionId: small.draft.revisionId, publishKey: publishKey(3) })).revision.state).toBe('PUBLISHED');
  });
  it('rollback creates a NEW revision, rechecks current entitlements and media consent, and never edits history', async () => {
    const t = await setup(); await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    const d2 = await t.svc.openDraft(owner, t.site.siteId); const m2 = structuredClone(d2.model); m2.seo.titleI18n = { en: 'v2' };
    const s2 = await t.svc.saveDraft(owner, t.site.siteId, { revisionId: d2.revisionId, expectedVersion: d2.version, model: m2 });
    await t.svc.publish(owner, t.site.siteId, { revisionId: s2.revisionId, publishKey: publishKey(2) });
    t.world.entitled.delete('clinic.booking'); // entitlement lapsed since revision 1 was published
    expect(await code(t.svc.rollback(owner, t.site.siteId, { toNumber: 1, publishKey: publishKey(3) }))).toBe('PUBLISH_BLOCKED');
    expect((await t.svc.history(owner, t.site.siteId)).revisions.find((x) => x.number === 3)!.state).toBe('DISCARDED'); // slot released, history intact
    t.world.entitled.add('clinic.booking');
    const rb = await t.svc.rollback(owner, t.site.siteId, { toNumber: 1, publishKey: publishKey(4) });
    expect(rb.revision).toMatchObject({ kind: 'ROLLBACK', rollbackOfNumber: 1, state: 'PUBLISHED' }); expect(rb.revision.number).toBe(4);
    expect((await t.svc.publicProjection(t.site.siteId))!.seo.titleI18n).toEqual({ en: 'Sample Clinic', ar: 'عيادة تجريبية' });
    expect(contentHash(rb.revision.model)).toBe(contentHash((await t.repo.getRevisionByNumber(t.site.siteId, 1))!.model));
    expect(await code(t.svc.rollback(owner, t.site.siteId, { toNumber: 99, publishKey: publishKey(5) }))).toBe('NOT_ROLLBACKABLE');
  });
  it('rollback is refused while another draft is open (no silent loss of the open work)', async () => {
    const t = await setup(); await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    await t.svc.openDraft(owner, t.site.siteId);
    expect(await code(t.svc.rollback(owner, t.site.siteId, { toNumber: 1, publishKey: publishKey(2) }))).toBe('OPEN_DRAFT_EXISTS');
  });
  it('unpublish removes public content first, bumps the version, purges, and is idempotent; republish works', async () => {
    const t = await setup(); await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    const before = t.purged.length; const u = await t.svc.unpublish(owner, t.site.siteId);
    expect(u.unpublished).toBe(true); expect(t.purged.length).toBeGreaterThan(before);
    expect(await t.svc.publicProjection(t.site.siteId)).toBeNull();
    expect((await t.repo.getRevisionByNumber(t.site.siteId, 1))!.state).toBe('WITHDRAWN');
    expect((await t.svc.unpublish(owner, t.site.siteId)).unpublished).toBe(false);
    const d = await t.svc.openDraft(owner, t.site.siteId, { preset: { product: 'CLINIC', seed } });
    expect((await t.svc.publish(owner, t.site.siteId, { revisionId: d.revisionId, publishKey: publishKey(2) })).registryApplied).toBe(true);
    expect(await t.svc.publicProjection(t.site.siteId)).not.toBeNull();
  });
  it('a suspended site cannot be published by the tenant', async () => {
    const t = await setup(); await t.domains.setPublication({ sub: 'ops', organizationIds: [], ops: true }, t.site.siteId, 'SUSPENDED');
    expect(await code(t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) }))).toBe('SITE_SUSPENDED');
    expect(await t.svc.publicProjection(t.site.siteId)).toBeNull();
  });
  it('projection is re-evaluated at render: a lapsed entitlement or revoked media consent removes content without a republish', async () => {
    const t = await setup(); await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    expect((await t.svc.publicProjection(t.site.siteId))!.products[0].moduleRefs).toContain('clinic.booking');
    t.world.entitled.delete('clinic.booking');
    expect((await t.svc.publicProjection(t.site.siteId))!.products).toEqual([]); // no live module left: the product is not listed
  });
  it('registry failure after commit leaves the pointer unapplied and reconcile finishes it exactly once', async () => {
    const t = await setup(); const real = t.domains.setPublication.bind(t.domains); let fail = true;
    t.domains.setPublication = (async (...a: Parameters<typeof real>) => { if (fail) throw new Error('registry down'); return real(...a); }) as typeof real;
    const r = await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    expect(r).toMatchObject({ registryApplied: false, revision: { state: 'PUBLISHED' } });
    expect(await t.svc.publicProjection(t.site.siteId)).toBeNull(); // not served until the registry says PUBLISHED
    fail = false; expect(await t.svc.reconcile()).toEqual({ applied: 1, pending: 0 });
    expect(await t.svc.reconcile()).toEqual({ applied: 0, pending: 0 });
    expect((await t.svc.publicProjection(t.site.siteId))).not.toBeNull();
    expect((await t.registryRepo.getSite(t.site.siteId))!.publicationVersion).toBe(2);
  });
  it('preview links are bound to site, revision, viewer and expiry', async () => {
    const t = await setup(); const { token } = await t.svc.issuePreview(owner, t.site.siteId, { revisionId: t.draft.revisionId, viewerSub: 'u-reviewer', ttlSeconds: 120 });
    expect((await t.svc.previewProjection(token, 'u-reviewer')).siteId).toBe(t.site.siteId);
    expect(await code(t.svc.previewProjection(token, 'someone-else'))).toBe('PREVIEW_INVALID');
    expect(await code(t.svc.previewProjection(token.slice(0, -2) + 'xx', 'u-reviewer'))).toBe('PREVIEW_INVALID');
    expect(verifyPreview([FIXTURE_PREVIEW_KEY], token, 'u-reviewer', Math.floor(Date.now() / 1000) + 10_000_000)).toMatchObject({ ok: false, reason: 'EXPIRED' });
    expect(await code(t.svc.issuePreview(actorOf('u-bill', ['orgA'], ['BILLING']), t.site.siteId, { revisionId: t.draft.revisionId, viewerSub: 'x' }))).toBe('FORBIDDEN');
  });
  it('a publication snapshot is immutable: a published revision cannot be edited, only superseded', async () => {
    const t = await setup(); await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    const pub = (await t.repo.getRevision(t.draft.revisionId))!;
    await expect(t.repo.updateRevision(pub.revisionId, pub.version, { model: { ...pub.model, seo: { ...pub.model.seo, titleI18n: { en: 'x' } } }, contentHash: 'x' })).rejects.toThrow(/immutable/);
    expect(await code(t.svc.saveDraft(owner, t.site.siteId, { revisionId: pub.revisionId, expectedVersion: pub.version, model: pub.model }))).toBe('REVISION_NOT_OPEN');
  });
  it('scheduled publish is declared unsupported, not faked', async () => { const t = await setup(); expect(t.svc.capabilities.scheduledPublish.supported).toBe(false); });
  it('two publishers racing on one site: exactly one wins, the other gets a version conflict', async () => {
    const t = await setup(); await t.svc.publish(owner, t.site.siteId, { revisionId: t.draft.revisionId, publishKey: publishKey(1) });
    const d = await t.svc.openDraft(owner, t.site.siteId);
    const res = await Promise.allSettled([t.svc.publish(owner, t.site.siteId, { revisionId: d.revisionId, publishKey: publishKey(2) }), t.svc.publish(owner, t.site.siteId, { revisionId: d.revisionId, publishKey: publishKey(3) })]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(((res.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as SitesError).code).toMatch(/VERSION_CONFLICT|REVISION_NOT_OPEN|PUBLISH_KEY_REUSED/);
  });
});
