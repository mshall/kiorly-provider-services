import { SitesError } from '../provider-sites.service';
import type { Offering } from '../my-website/ports';
import { buildWorkspace } from '../my-website/testkit';
import { PRODUCT_ROUTE_PREFIX, type ProductKey, type SiteModel } from '../site-model';
import { effectiveProducts, type RightRule } from './rules-core';

// Synthetic fixtures only: fictional organisations, branches and practitioners.
const DOC = 'cl-doctor';
const ITEMS: Offering[] = [
  { ref: 'cl-visit', product: 'CLINIC', kind: 'SERVICE', label: { en: 'Visit', ar: 'زيارة' } },
  { ref: DOC, product: 'CLINIC', kind: 'PRACTITIONER', label: { en: 'Dr Sample', ar: 'د نموذج' } },
];
const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'OK'; } catch (e) { if (e instanceof SitesError) return e.code; throw e; } };

async function setup(o: { branchId?: string | null; products?: ProductKey[] } = {}) {
  let t = Date.parse('2026-12-24T10:00:00Z');
  const w = await buildWorkspace({ clock: () => new Date((t += 1000)) });
  const branchId = o.branchId ?? null;
  const site = await w.provision('dr-sample', 'orgA', branchId);
  w.owners.addOwner('orgA', 'u-owner'); w.owners.addMember('orgA', 'u-pub'); w.owners.addMember('orgA', 'u-author');
  w.entitled.set('DENTAL', new Set(['dental.request']));
  w.bindings.register({ product: 'CLINIC', entitledModules: async () => [...(w.entitled.get('CLINIC') ?? [])], offerings: async () => ITEMS });
  await w.store.putGrant({ siteId: site.siteId, sub: 'u-pub', roles: ['PUBLISHER'], branchIds: [], grantedBy: 'u-owner' });
  await w.store.putGrant({ siteId: site.siteId, sub: 'u-author', roles: ['AUTHOR'], branchIds: [], grantedBy: 'u-owner' });
  const owner = await w.as('u-owner', site.siteId);
  const products = o.products ?? (['CLINIC'] as ProductKey[]);
  /** Saves a draft with a team section naming the practitioner and returns it, unpublished. */
  const draft = async (mutate: (m: SiteModel) => void = () => undefined) => {
    const d = await w.engine.openDraft(owner, site.siteId, { preset: { product: 'CLINIC', seed: { displayNameI18n: { en: 'Sample', ar: 'نموذج' } } } });
    const m = structuredClone(d.model);
    m.products = products.map((p) => ({ product: p, enabled: true, visibility: 'PUBLIC' as const, routePrefix: PRODUCT_ROUTE_PREFIX[p], moduleRefs: [p === 'CLINIC' ? 'clinic.booking' : 'dental.request', 'platform.portal_handoff'] }));
    m.pages[0]!.sections = m.pages[0]!.sections.filter((s) => s.type !== 'TEAM').concat({ sectionId: 'sc-team', type: 'TEAM', titleI18n: { en: 'Our team', ar: 'فريقنا' }, refs: [DOC] });
    if (products.length > 1) m.theme.templateId = 'tpl-center-v1';
    mutate(m);
    return w.engine.saveDraft(owner, site.siteId, { revisionId: d.revisionId, expectedVersion: d.version, model: m });
  };
  const approve = async (actor = owner, siteId = site.siteId) => {
    const a = await w.governance.requestAffiliation(actor, siteId, DOC);
    return w.governance.decideAffiliation(actor, siteId, { ref: DOC, decision: 'APPROVE', expectedVersion: a.version });
  };
  let k = 0;
  const publish = (revisionId: string, sub = 'u-owner') => w.as(sub, site.siteId).then((a) => w.engine.publish(a, site.siteId, { revisionId, publishKey: `publish-key-${++k}` }));
  return { ...w, site, owner, draft, approve, publish };
}
const team = async (w: Awaited<ReturnType<typeof setup>>) => (await w.engine.publicProjection(w.site.siteId))!.pages.flatMap((p) => p.sections).filter((s) => s.type === 'TEAM');

describe('V6 B14: per-product publishing rights', () => {
  const rule = (branchId: string | null, sub: string | null, products: ProductKey[]): RightRule => ({ organizationId: 'orgA', branchId, sub, products, updatedBy: 'u-owner' });
  const at = (rules: RightRule[], branchId: string | null = 'br-1') => { const r = effectiveProducts(rules, 'u1', { organizationId: 'orgA', branchId }); return r ? [...r] : null; };

  it('takes the most specific rule: branch member, branch default, organisation member, organisation default', () => {
    const all = [rule(null, null, ['LAB']), rule(null, 'u1', ['DENTAL']), rule('br-1', null, ['NURSING']), rule('br-1', 'u1', ['PHARMACY'])];
    expect(at(all)).toEqual(['PHARMACY']);
    expect(at(all.slice(0, 3))).toEqual(['NURSING']);
    expect(at(all.slice(0, 2))).toEqual(['DENTAL']);
    expect(at(all.slice(0, 1))).toEqual(['LAB']);
    expect(at([])).toBeNull();
    expect(at(all, 'br-2')).toEqual(['DENTAL']); // another branch's override never applies
    expect(at(all, null)).toEqual(['DENTAL']);
    expect(at([rule(null, null, ['LAB']), rule('br-1', null, [])])).toEqual([]); // an empty override denies
    expect(effectiveProducts(all, 'u1', { organizationId: 'orgB', branchId: 'br-1' })).toBeNull();
  });

  it('refuses a publisher who lacks any product of the site, and writes nothing', async () => {
    const w = await setup({ products: ['CLINIC', 'DENTAL'] }); await w.approve();
    await w.governance.setRight(w.owner, w.site.siteId, { scope: 'ORGANIZATION', sub: 'u-pub', products: ['CLINIC'] });
    const d = await w.draft();
    await expect(w.publish(d.revisionId, 'u-pub')).rejects.toMatchObject({ code: 'FORBIDDEN', detail: { action: 'PUBLISH_PRODUCT', products: ['DENTAL'] } });
    expect(await w.engine.publicProjection(w.site.siteId)).toBeNull();
    await w.governance.setRight(w.owner, w.site.siteId, { scope: 'ORGANIZATION', sub: 'u-pub', products: ['CLINIC', 'DENTAL'] });
    await w.publish(d.revisionId, 'u-pub');
    expect((await w.engine.publicProjection(w.site.siteId))!.products).toHaveLength(2);
  });

  it('also guards unpublish and rollback, and counts the products being removed', async () => {
    const w = await setup({ products: ['CLINIC', 'DENTAL'] }); await w.approve();
    await w.publish((await w.draft()).revisionId);
    await w.publish((await w.draft((m) => { m.products = m.products.filter((p) => p.product === 'CLINIC'); })).revisionId);
    const two = await w.draft((m) => { m.products = m.products.filter((p) => p.product === 'CLINIC'); });
    await w.governance.setRight(w.owner, w.site.siteId, { scope: 'ORGANIZATION', sub: null, products: ['CLINIC'] });
    const pub = await w.as('u-pub', w.site.siteId);
    await w.engine.discardDraft(w.owner, w.site.siteId, { revisionId: two.revisionId, expectedVersion: two.version });
    // restoring revision 1 would bring Dental back
    expect(await code(w.engine.rollback(pub, w.site.siteId, { toNumber: 1, publishKey: 'rollback-key-1' }))).toBe('FORBIDDEN');
    expect(await code(w.engine.unpublish(pub, w.site.siteId))).toBe('OK');
  });

  it('a branch override narrows the organisation default for that branch site', async () => {
    const w = await setup({ branchId: 'br-1' }); await w.approve();
    await w.governance.setRight(w.owner, w.site.siteId, { scope: 'ORGANIZATION', sub: null, products: ['CLINIC'] });
    await w.governance.setRight(w.owner, w.site.siteId, { scope: 'BRANCH', sub: null, products: [] });
    const d = await w.draft();
    expect(await code(w.publish(d.revisionId, 'u-pub'))).toBe('FORBIDDEN');
    expect(await code(w.publish(d.revisionId))).toBe('OK'); // the owner is never locked out
    await w.governance.setRight(w.owner, w.site.siteId, { scope: 'BRANCH', sub: null, products: null });
    expect((await w.governance.listRights(await w.as('u-pub', w.site.siteId), w.site.siteId)).yourProducts).toEqual(['CLINIC']);
  });

  it('a right withdrawn while the publish is being checked stops it', async () => {
    const w = await setup(); await w.approve();
    const d = await w.draft();
    w.profile.onCall = async () => { await w.governanceStore.putRight({ organizationId: 'orgA', branchId: null, sub: 'u-pub', products: [], updatedBy: 'u-owner' }); };
    expect(await code(w.publish(d.revisionId, 'u-pub'))).toBe('FORBIDDEN');
  });

  it('only an owner sets rights, only for members, and a right never gives a role', async () => {
    const w = await setup();
    const pub = await w.as('u-pub', w.site.siteId);
    const set = { scope: 'ORGANIZATION' as const, sub: 'u-pub', products: ['CLINIC'] };
    expect(await code(w.governance.setRight(pub, w.site.siteId, set))).toBe('FORBIDDEN');
    expect(await code(w.governance.setRight({ ...pub, roles: ['OWNER'] }, w.site.siteId, set))).toBe('FORBIDDEN'); // claimed roles are ignored
    expect(await code(w.governance.setRight(w.owner, w.site.siteId, { ...set, sub: 'u-stranger' }))).toBe('FORBIDDEN');
    expect(await code(w.governance.setRight(w.owner, w.site.siteId, { ...set, products: ['SPA'] }))).toBe('MODEL_INVALID');
    expect(await code(w.governance.setRight(w.owner, w.site.siteId, { ...set, scope: 'BRANCH' }))).toBe('MODEL_INVALID');
    await w.governance.setRight(w.owner, w.site.siteId, { ...set, sub: 'u-author' });
    expect(await code(w.publish((await w.draft()).revisionId, 'u-author'))).toBe('FORBIDDEN');
  });
});

describe('V6 B15: practitioner affiliation approval', () => {
  it('denies by default: publish is blocked, the preview and page name nobody', async () => {
    const w = await setup();
    const d = await w.draft();
    await expect(w.publish(d.revisionId)).rejects.toMatchObject({ code: 'PUBLISH_BLOCKED', detail: { blockers: [{ code: 'PRACTITIONER_NOT_APPROVED', path: DOC }] } });
    const t = await w.svc.issuePreview(w.owner, w.site.siteId, { revisionId: d.revisionId });
    const preview = await w.svc.previewProjection('u-owner', t.token);
    expect(JSON.stringify(preview)).not.toContain(DOC);
    expect(JSON.stringify(preview)).not.toContain('Our team');
  });

  it('a request is not an approval; a practitioner placed among services is held back too', async () => {
    const w = await setup();
    await w.governance.requestAffiliation(await w.as('u-author', w.site.siteId), w.site.siteId, DOC);
    const d = await w.draft((m) => { m.pages[0]!.sections = m.pages[0]!.sections.filter((s) => s.type !== 'TEAM').concat({ sectionId: 'sc-srv', type: 'SERVICES', refs: ['cl-visit', DOC] }); });
    expect(await code(w.publish(d.revisionId))).toBe('PUBLISH_BLOCKED');
    const t = await w.svc.issuePreview(w.owner, w.site.siteId, { revisionId: d.revisionId });
    const preview = await w.svc.previewProjection('u-owner', t.token);
    expect(preview.pages[0]!.sections.find((s) => s.type === 'SERVICES')!.refs).toEqual(['cl-visit']);
  });

  it('shows the practitioner once approved, and revoking removes them at once and bumps the publication version', async () => {
    const w = await setup();
    const ok = await w.approve();
    await w.publish((await w.draft()).revisionId);
    expect((await team(w))[0]!.refs).toEqual([DOC]);
    const before = (await w.registryRepo.getSite(w.site.siteId))!.publicationVersion;
    await w.governance.decideAffiliation(w.owner, w.site.siteId, { ref: DOC, decision: 'REVOKE', expectedVersion: ok.version });
    expect(await team(w)).toEqual([]);
    expect((await w.registryRepo.getSite(w.site.siteId))!.publicationVersion).toBeGreaterThan(before);
    expect((await w.governance.listAffiliations(w.owner, w.site.siteId)).practitioners[0]).toMatchObject({ status: 'REVOKED', public: false });
  });

  it('refuses decisions by non-owners, stale versions, wrong transitions and unknown practitioners', async () => {
    const w = await setup();
    const author = await w.as('u-author', w.site.siteId);
    const a = await w.governance.requestAffiliation(author, w.site.siteId, DOC);
    const decide = (actor: typeof author, decision: 'APPROVE' | 'REVOKE', expectedVersion: number) => w.governance.decideAffiliation(actor, w.site.siteId, { ref: DOC, decision, expectedVersion });
    expect(await code(decide(author, 'APPROVE', a.version))).toBe('FORBIDDEN');
    expect(await code(decide(await w.as('u-pub', w.site.siteId), 'APPROVE', a.version))).toBe('FORBIDDEN');
    expect(await code(decide(w.owner, 'APPROVE', a.version + 1))).toBe('VERSION_CONFLICT');
    expect(await code(decide(w.owner, 'REVOKE', a.version))).toBe('BAD_STATE');
    expect(await code(w.governance.requestAffiliation(author, w.site.siteId, 'cl-visit'))).toBe('MODEL_INVALID');
    expect(await code(w.governance.requestAffiliation(await w.as('u-pub', w.site.siteId), w.site.siteId, DOC))).toBe('FORBIDDEN');
  });

  it('keeps tenants apart: another organisation can neither see, decide nor inherit an approval', async () => {
    const w = await setup(); await w.approve();
    const other = await w.provision('other-site', 'orgB'); w.owners.addOwner('orgB', 'u-b');
    const b = await w.as('u-b', other.siteId);
    expect((await w.governance.listAffiliations(b, other.siteId)).practitioners[0]).toMatchObject({ status: 'NOT_REQUESTED', public: false });
    expect(await code(w.governance.listAffiliations(b, w.site.siteId))).toBe('SITE_NOT_FOUND');
    expect(await code(w.governance.requestAffiliation(b, w.site.siteId, DOC))).toBe('SITE_NOT_FOUND');
    expect(await code(w.governance.decideAffiliation(b, w.site.siteId, { ref: DOC, decision: 'REVOKE', expectedVersion: 2 }))).toBe('SITE_NOT_FOUND');
    expect(await code(w.governance.setRight(b, w.site.siteId, { scope: 'ORGANIZATION', sub: null, products: [] }))).toBe('SITE_NOT_FOUND');
    expect((await w.governanceStore.listAffiliations('orgB'))).toEqual([]);
  });

  it('a branch can withdraw an organisation approval for itself only; an organisation revocation ends every branch', async () => {
    const w = await setup();
    const b1 = await w.provision('branch-one', 'orgA', 'br-1'); const b2 = await w.provision('branch-two', 'orgA', 'br-2');
    const o1 = await w.as('u-owner', b1.siteId); const o2 = await w.as('u-owner', b2.siteId);
    const org = await w.approve();
    const status = async (a: typeof o1, id: string) => (await w.governance.listAffiliations(a, id)).practitioners[0]!.status;
    expect(await status(o1, b1.siteId)).toBe('APPROVED');
    await w.governance.decideAffiliation(o1, b1.siteId, { ref: DOC, decision: 'REVOKE', expectedVersion: org.version });
    expect([await status(o1, b1.siteId), await status(o2, b2.siteId), await status(w.owner, w.site.siteId)]).toEqual(['REVOKED', 'APPROVED', 'APPROVED']);
    await w.approve(o1, b1.siteId);
    await w.governance.decideAffiliation(w.owner, w.site.siteId, { ref: DOC, decision: 'REVOKE', expectedVersion: org.version });
    expect([await status(o1, b1.siteId), await status(o2, b2.siteId)]).toEqual(['REVOKED', 'REVOKED']);
  });
});
