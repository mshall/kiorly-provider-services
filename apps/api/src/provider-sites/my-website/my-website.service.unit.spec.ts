import { SitesError } from '../provider-sites.service';
import { buildWorkspace } from './testkit';

const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof SitesError ? e.code : `ERR:${(e as Error).message}`; } };
const blockers = async (p: Promise<unknown>) => { try { await p; return []; } catch (e) { return ((e as SitesError).detail?.blockers as Array<{ code: string; fixLink?: string }>) ?? []; } };
const key = (() => { let n = 0; return () => `publish-key-${++n}-abcdef`; })();

async function setup() {
  let t = Date.parse('2026-12-21T10:00:00Z');
  const w = await buildWorkspace({ clock: () => new Date((t += 2000)) });
  const site = await w.provision('dr-sample', 'orgA');
  w.owners.addOwner('orgA', 'u-owner');
  const owner = await w.as('u-owner', site.siteId);
  return { ...w, site, siteId: site.siteId, owner };
}
/** Launch to the point of a publishable draft through the real wizard. */
async function launch(t: Awaited<ReturnType<typeof setup>>, cohort = 'AUTOMATION') {
  const run = (await t.svc.launchStart(t.owner, t.siteId, { product: 'CLINIC', cohort })).run.runId;
  const step = (s: string, input: Record<string, unknown> = {}) => t.svc.launchStep(t.owner, t.siteId, run, { step: s, input });
  return { run, step };
}

describe('V6-C My Website: quick launch', () => {
  it('five steps from a verified profile to the first included-domain publication, with timing, and the public projection serves it', async () => {
    const t = await setup(); const l = await launch(t);
    expect((await l.step('PRESET')).currentStep).toBe('BRAND');
    expect((await l.step('BRAND', { paletteId: 'pal-forest', templateId: 'tpl-clinic-calm-v1' })).currentStep).toBe('OFFERINGS');
    expect((await l.step('OFFERINGS', { refs: ['svc-consult'] })).currentStep).toBe('URL');
    expect((await l.step('URL', { confirm: true })).detail).toMatchObject({ url: expect.stringMatching(/^https:\/\/dr-sample\./) });
    const prev = await l.step('PREVIEW_PUBLISH'); expect((prev as { preview: { path: string } }).preview.path).toMatch(/^\/preview\?t=/); expect(prev.currentStep).toBe('PREVIEW_PUBLISH');
    const done = await l.step('PREVIEW_PUBLISH', { publish: true, publishKey: key() });
    expect(done.run.state).toBe('PUBLISHED'); expect(done.report).toMatchObject({ stepsCompleted: 5, state: 'PUBLISHED', failures: 0, humanEvidence: false });
    expect(done.report.activeMs).toBeGreaterThan(0); expect(done.report.withinTarget).toBe(true);
    const proj = await t.engine.publicProjection(t.siteId); expect(proj!.theme.palette.primary).toBe('#166534'); expect(proj!.pages[0].sections.find((s) => s.type === 'SERVICES')!.refs).toEqual(['svc-consult']);
    expect((await t.svc.launchRuns(t.owner, t.siteId)).summary).toMatchObject({ published: 1, humanRuns: 0 });
  });
  it('blocks with exact blockers and fix links, and records the failure on the step', async () => {
    const t = await setup(); t.profile.verified = false; const l = await launch(t);
    expect(await blockers(l.step('PRESET'))).toEqual([{ code: 'PROFILE_NOT_VERIFIED', fixLink: 'profile' }]);
    t.profile.verified = true; await l.step('PRESET'); await l.step('BRAND', {});
    expect((await blockers(l.step('OFFERINGS', { refs: ['svc-not-eligible'] }))).map((b) => b.code)).toEqual(['OFFERING_NOT_ELIGIBLE']);
    expect((await blockers(l.step('OFFERINGS', { refs: [] }))).map((b) => b.code)).toEqual(['OFFERINGS_REQUIRED']);
    const rep = (await t.svc.launchGet(t.owner, t.siteId, l.run)).report; expect(rep.failures).toBe(3); expect(rep.stepsCompleted).toBe(2);
    t.offerings.set('CLINIC', []); expect((await blockers(l.step('OFFERINGS', { refs: ['svc-consult'] }))).map((b) => b.code)).toEqual(['OFFERING_NOT_ELIGIBLE']);
  });
  it('an unbound or unentitled product cannot reach publication: the blocker names the module and where to fix it', async () => {
    const t = await setup(); t.entitled.set('CLINIC', new Set()); const l = await launch(t);
    await l.step('PRESET'); await l.step('BRAND', {}); await l.step('OFFERINGS', { refs: ['svc-consult'] }); await l.step('URL', { confirm: true });
    const b = await blockers(l.step('PREVIEW_PUBLISH', { publish: true }));
    expect(b.map((x) => x.code)).toEqual(expect.arrayContaining(['MODULE_NOT_ENTITLED'])); expect(b.find((x) => x.code === 'MODULE_NOT_ENTITLED')!.fixLink).toMatch(/^my-website\/modules\//);
    expect(await t.engine.publicProjection(t.siteId)).toBeNull();
  });
  it('step order is enforced, assistance and abandon are recorded, an automation run is not human evidence', async () => {
    const t = await setup(); const l = await launch(t);
    expect(await code(l.step('BRAND'))).toBe('BAD_STATE');
    expect((await t.svc.launchAssist(t.owner, t.siteId, l.run, 'where is the logo')).report.assists).toBe(1);
    expect((await t.svc.launchAbandon(t.owner, t.siteId, l.run)).run.state).toBe('ABANDONED'); expect(await code(l.step('PRESET'))).toBe('BAD_STATE');
  });
  it('the URL step waits for confirmation', async () => {
    const t = await setup(); const l = await launch(t); await l.step('PRESET'); await l.step('BRAND', {}); await l.step('OFFERINGS', { refs: ['svc-consult'] });
    expect(await code(l.step('URL'))).toBe('BAD_STATE');
  });
});

describe('V6-C My Website: editing, review and publication', () => {
  async function drafted(t: Awaited<ReturnType<typeof setup>>) { return t.svc.openDraft(t.owner, t.siteId, 'CLINIC'); }
  const svcOps = (t: Awaited<ReturnType<typeof setup>>) => async (d: { revisionId: string; version: number }, ops: unknown[]) => t.svc.edit(t.owner, t.siteId, { revisionId: d.revisionId, expectedVersion: d.version, ops });

  it('overview reports state, URL, draft changes and blockers; no analytics source means no invented numbers', async () => {
    const t = await setup(); let o = await t.svc.overview(t.owner, t.siteId);
    expect(o).toMatchObject({ publicationState: 'NOT_PUBLISHED', draft: null, url: expect.stringMatching(/^https:\/\//) }); expect(o.metrics.available).toBe(false);
    const d = await drafted(t); await svcOps(t)(d, [{ op: 'setTheme', paletteId: 'pal-plum' }]);
    o = await t.svc.overview(t.owner, t.siteId); expect(o.draft!.changeCount).toBeGreaterThan(0); expect(o.readiness!.ready).toBe(true);
    t.profile.verified = false; o = await t.svc.overview(t.owner, t.siteId); expect(o.readiness!.blockers).toEqual([{ code: 'PROFILE_NOT_VERIFIED', fixLink: 'profile' }]);
  });
  it('simultaneous editors: both read the same version, only the first save lands, the second is told to reload', async () => {
    const t = await setup(); const d = await drafted(t);
    const edit = svcOps(t);
    const [a, b] = await Promise.allSettled([edit(d, [{ op: 'setSeo', titleI18n: { en: 'A' } }]), edit(d, [{ op: 'setSeo', titleI18n: { en: 'B' } }])]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    const lost = (a.status === 'rejected' ? a : b) as PromiseRejectedResult; expect((lost.reason as SitesError).code).toBe('VERSION_CONFLICT');
    const cur = await t.svc.draft(t.owner, t.siteId); expect(['A', 'B']).toContain(cur!.model!.seo.titleI18n.en);
  });
  it('raw scripts, unknown fields and unapproved templates never reach the draft', async () => {
    const t = await setup(); const d = await drafted(t); const edit = svcOps(t);
    expect(await code(edit(d, [{ op: 'upsertSection', pageId: 'pg-home', section: { type: 'TEXT', bodyI18n: { en: '<script>x</script>' } } }]))).toBe('MODEL_INVALID');
    expect(await code(edit(d, [{ op: 'upsertSection', pageId: 'pg-home', section: { type: 'TEXT', rawHtml: '<b>x</b>' } }]))).toBe('MODEL_INVALID');
    expect(await code(edit(d, [{ op: 'setTheme', templateId: 'tpl-from-the-internet' }]))).toBe('MODEL_INVALID');
    expect(await code(edit(d, [{ op: 'doAnything' }]))).toBe('MODEL_INVALID');
    expect((await t.svc.draft(t.owner, t.siteId))!.version).toBe(d.version);
  });
  it('small-practice default: the owner authors, approves and publishes alone; separation of duties switches the rules', async () => {
    const t = await setup(); const d = await drafted(t);
    const r1 = await t.svc.publish(t.owner, t.siteId, { revisionId: d.revisionId, publishKey: key() }); expect(r1.revision.state).toBe('PUBLISHED');
    t.owners.addMember('orgA', 'u-author'); t.owners.addMember('orgA', 'u-rev'); t.owners.addMember('orgA', 'u-pub');
    await t.svc.grant(t.owner, t.siteId, { sub: 'u-author', preset: 'FRONT_DESK' }); await t.svc.grant(t.owner, t.siteId, { sub: 'u-rev', roles: ['REVIEWER'] }); await t.svc.grant(t.owner, t.siteId, { sub: 'u-pub', roles: ['PUBLISHER'] });
    await t.svc.setPolicy(t.owner, t.siteId, { separationOfDuties: true });
    const author = await t.as('u-author', t.siteId); const reviewer = await t.as('u-rev', t.siteId); const publisher = await t.as('u-pub', t.siteId);
    const d2 = await t.svc.openDraft(author, t.siteId); const e = await t.svc.edit(author, t.siteId, { revisionId: d2.revisionId, expectedVersion: d2.version, ops: [{ op: 'setSeo', titleI18n: { en: 'New' } }] });
    expect(await code(t.svc.publish(author, t.siteId, { revisionId: d2.revisionId, publishKey: key() }))).toBe('FORBIDDEN');
    expect(await code(t.svc.publish(publisher, t.siteId, { revisionId: d2.revisionId, publishKey: key() }))).toBe('NEEDS_REVIEW');
    const sub = await t.svc.submit(author, t.siteId, { revisionId: d2.revisionId, expectedVersion: e.revision.version });
    expect(await code(t.svc.review(author, t.siteId, { revisionId: d2.revisionId, expectedVersion: sub.version, decision: 'APPROVE' }))).toBe('FORBIDDEN');
    const appr = await t.svc.review(reviewer, t.siteId, { revisionId: d2.revisionId, expectedVersion: sub.version, decision: 'APPROVE' }); expect(appr.state).toBe('APPROVED');
    expect(await code(t.svc.edit(publisher, t.siteId, { revisionId: d2.revisionId, expectedVersion: appr.version, ops: [{ op: 'setSeo', titleI18n: { en: 'x' } }] }))).toBe('FORBIDDEN');
    expect((await t.svc.publish(publisher, t.siteId, { revisionId: d2.revisionId, publishKey: key() })).revision.state).toBe('PUBLISHED');
  });
  it('billing sees the site but changes nothing; branch managers only work on their own branch site; outsiders see "not found"', async () => {
    const t = await setup(); const d = await drafted(t);
    t.owners.addMember('orgA', 'u-bill'); await t.svc.grant(t.owner, t.siteId, { sub: 'u-bill', roles: ['BILLING'] }); const bill = await t.as('u-bill', t.siteId);
    expect((await t.svc.overview(bill, t.siteId)).you.roles).toEqual(['BILLING']);
    expect(await code(t.svc.edit(bill, t.siteId, { revisionId: d.revisionId, expectedVersion: d.version, ops: [{ op: 'setSeo', titleI18n: { en: 'x' } }] }))).toBe('FORBIDDEN');
    expect(await code(t.svc.grant(bill, t.siteId, { sub: 'u-x', roles: ['AUTHOR'] }))).toBe('FORBIDDEN');
    const branchSite = await t.provision('branch-one', 'orgA', 'br-1'); t.owners.addMember('orgA', 'u-bm');
    await t.svc.grant(t.owner, branchSite.siteId, { sub: 'u-bm', roles: ['BRANCH_MANAGER'], branchIds: ['br-1'] });
    expect(await code(t.svc.grant(t.owner, t.siteId, { sub: 'u-bm', roles: ['BRANCH_MANAGER'], branchIds: ['br-1'] }))).toBe('MODEL_INVALID');
    expect(await code(t.as('u-bm', t.siteId))).toBe('SITE_NOT_FOUND');
    const bm = await t.as('u-bm', branchSite.siteId); expect((await t.svc.openDraft(bm, branchSite.siteId, 'CLINIC')).state).toBe('DRAFT');
    expect(await code(t.as('u-nobody', t.siteId))).toBe('SITE_NOT_FOUND');
    const other = await t.provision('dr-other', 'orgB'); t.owners.addOwner('orgB', 'u-ownerB');
    expect(await code(t.as('u-ownerB', t.siteId))).toBe('SITE_NOT_FOUND'); expect(await code(t.as('u-owner', other.siteId))).toBe('SITE_NOT_FOUND');
  });
  it('roles go only to organisation members and only an owner can grant', async () => {
    const t = await setup();
    expect(await code(t.svc.grant(t.owner, t.siteId, { sub: 'u-stranger', roles: ['AUTHOR'] }))).toBe('FORBIDDEN');
    expect(await code(t.svc.grant(t.owner, t.siteId, { sub: 'u-owner', roles: ['OWNER'] }))).toBe('MODEL_INVALID');
    t.owners.addMember('orgA', 'u-x'); await t.svc.grant(t.owner, t.siteId, { sub: 'u-x', roles: ['AUTHOR', 'OWNER' as never] });
    expect((await t.svc.listAccess(t.owner, t.siteId)).grants[0].roles).toEqual(['AUTHOR']);
    expect((await t.svc.revoke(t.owner, t.siteId, 'u-x')).revoked).toBe(true); expect(await code(t.as('u-x', t.siteId))).toBe('SITE_NOT_FOUND');
  });
  it('a permission revoked while a publish is being validated stops the publish: nothing is committed', async () => {
    const t = await setup(); t.owners.addMember('orgA', 'u-pub'); await t.svc.grant(t.owner, t.siteId, { sub: 'u-pub', roles: ['PUBLISHER', 'AUTHOR'] });
    const pub = await t.as('u-pub', t.siteId); const d = await t.svc.openDraft(pub, t.siteId, 'CLINIC');
    t.profile.onCall = async () => { t.profile.onCall = null; await t.svc.revoke(t.owner, t.siteId, 'u-pub'); }; // revoked during context validation, after the first permission check
    expect(await code(t.svc.publish(pub, t.siteId, { revisionId: d.revisionId, publishKey: key() }))).toBe('PERMISSION_REVOKED');
    expect(await t.engine.publicProjection(t.siteId)).toBeNull(); expect((await t.registryRepo.getSite(t.siteId))!.publication).toBe('UNPUBLISHED');
    expect((await t.engine.history(t.owner, t.siteId)).live).toBeNull();
    expect(await code(t.svc.publish(t.owner, t.siteId, { revisionId: d.revisionId, publishKey: key() }))).toBe('OK');
  });
  it('rollback restores presentation only and re-checks entitlements and media consent now', async () => {
    const t = await setup(); const d = await drafted(t); const e1 = await svcOps(t)(d, [{ op: 'setTheme', logoMedia: { mediaId: 'media-logo-1', consentRef: 'consent-1', altI18n: { en: 'Logo', ar: 'شعار' } } }]);
    await t.svc.publish(t.owner, t.siteId, { revisionId: d.revisionId, publishKey: key() });
    const d2 = await t.svc.openDraft(t.owner, t.siteId); await svcOps(t)(d2, [{ op: 'setSeo', titleI18n: { en: 'v2' } }]); await t.svc.publish(t.owner, t.siteId, { revisionId: d2.revisionId, publishKey: key() });
    t.media.consented.delete('media-logo-1');
    const blocked = await blockers(t.svc.rollback(t.owner, t.siteId, { toNumber: 1, publishKey: key() })); expect(blocked.map((b) => b.code)).toContain('MEDIA_CONSENT_NOT_CURRENT');
    expect((await t.engine.history(t.owner, t.siteId)).live!.revisionNumber).toBe(2);
    t.media.consented.add('media-logo-1'); t.entitled.set('CLINIC', new Set());
    expect((await blockers(t.svc.rollback(t.owner, t.siteId, { toNumber: 1, publishKey: key() }))).map((b) => b.code)).toContain('MODULE_NOT_ENTITLED');
    t.entitled.set('CLINIC', new Set(['clinic.booking', 'clinic.practitioners']));
    const r = await t.svc.rollback(t.owner, t.siteId, { toNumber: 1, publishKey: key() }); expect(r.revision).toMatchObject({ kind: 'ROLLBACK', rollbackOfNumber: 1, state: 'PUBLISHED' }); expect(e1.revision.model!.seo).toBeDefined();
    expect((await t.engine.publicProjection(t.siteId))!.seo.titleI18n.en).not.toBe('v2');
  });
  it('unpublish takes public content down at once and invalidates caches', async () => {
    const t = await setup(); const d = await drafted(t); await t.svc.publish(t.owner, t.siteId, { revisionId: d.revisionId, publishKey: key() });
    const before = t.purged.length; expect(await t.engine.publicProjection(t.siteId)).not.toBeNull();
    const r = await t.svc.unpublish(t.owner, t.siteId); expect(r.unpublished).toBe(true); expect(t.purged.length).toBeGreaterThan(before); expect(await t.engine.publicProjection(t.siteId)).toBeNull();
    expect((await t.svc.overview(t.owner, t.siteId)).publicationState).toBe('NOT_PUBLISHED');
  });
  it('preview links are bound to one member and stop working when that member loses access; scheduled publish is declared unsupported', async () => {
    const t = await setup(); const d = await drafted(t); t.owners.addMember('orgA', 'u-rev'); await t.svc.grant(t.owner, t.siteId, { sub: 'u-rev', roles: ['REVIEWER'] });
    const link = await t.svc.issuePreview(t.owner, t.siteId, { revisionId: d.revisionId, viewerSub: 'u-rev' }); const tok = link.token;
    expect((await t.svc.previewProjection('u-rev', tok)).siteId).toBe(t.siteId);
    expect(await code(t.svc.previewProjection('u-owner', tok))).toBe('PREVIEW_INVALID');
    expect(await code(t.svc.issuePreview(t.owner, t.siteId, { revisionId: d.revisionId, viewerSub: 'u-stranger' }))).toBe('FORBIDDEN');
    await t.svc.revoke(t.owner, t.siteId, 'u-rev'); expect(await code(t.svc.previewProjection('u-rev', tok))).toBe('PREVIEW_INVALID');
    expect(await code(t.svc.schedule(t.owner, t.siteId))).toBe('UNSUPPORTED'); expect(t.engine.capabilities.scheduledPublish.supported).toBe(false);
  });
  it('sitesFor lists only the sites you hold a role on', async () => {
    const t = await setup(); await t.provision('dr-second', 'orgA'); t.owners.addMember('orgA', 'u-a'); await t.svc.grant(t.owner, t.siteId, { sub: 'u-a', roles: ['AUTHOR'] });
    expect((await t.svc.sitesFor('u-a', 'orgA')).map((s) => s.slug)).toEqual(['dr-sample']); expect(await t.svc.sitesFor('u-owner', 'orgA')).toHaveLength(2); expect(await t.svc.sitesFor('u-a', 'orgB')).toEqual([]);
  });
});
