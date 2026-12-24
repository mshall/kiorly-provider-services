import { toPageContent } from '../../provider-site-page/page-content';
import { composeRoutes } from '../../provider-site-discovery/site-routes-core';
import { SitesError } from '../provider-sites.service';
import type { SiteModel } from '../site-model';
import type { Offering } from './ports';
import { buildWorkspace } from './testkit';

// Synthetic fixtures only.
const ITEMS: Offering[] = [
  { ref: 'cl-visit', product: 'CLINIC', kind: 'SERVICE', label: { en: 'Visit', ar: 'زيارة' } },
  { ref: 'cl-doctor', product: 'CLINIC', kind: 'PRACTITIONER', label: { en: 'Dr Sample', ar: 'د نموذج' } },
  { ref: 'cl-branch', product: 'CLINIC', kind: 'BRANCH', label: { en: 'Main', ar: 'الرئيسي' } },
];
async function setup() {
  let t = Date.parse('2026-12-21T10:00:00Z');
  const w = await buildWorkspace({ clock: () => new Date((t += 2000)) });
  const site = await w.provision('dr-sample', 'orgA');
  w.owners.addOwner('orgA', 'u-owner');
  const owner = await w.as('u-owner', site.siteId);
  w.bindings.register({ product: 'CLINIC', entitledModules: async () => [...(w.entitled.get('CLINIC') ?? [])], offerings: async () => ITEMS });
  const run = (await w.svc.launchStart(owner, site.siteId, { product: 'CLINIC', cohort: 'AUTOMATION' })).run.runId;
  const step = (s: string, input: Record<string, unknown> = {}) => w.svc.launchStep(owner, site.siteId, run, { step: s, input });
  await step('PRESET'); await step('BRAND');
  return { ...w, site, owner, step };
}
const draft = async (w: Awaited<ReturnType<typeof setup>>): Promise<SiteModel> => (await (w.svc as unknown as { openRevision(id: string): Promise<{ model: SiteModel }> }).openRevision(w.site.siteId)).model;
const lists = (m: SiteModel) => Object.fromEntries(m.pages[0]!.sections.filter((s) => s.refs).map((s) => [s.type, s.refs]));

describe('B08b: quick launch files each offering in its own section', () => {
  it('puts services, practitioners and branches apart, so /doctors and /branches are composed', async () => {
    const w = await setup();
    await w.step('OFFERINGS', { refs: ['cl-visit', 'cl-doctor', 'cl-branch'] });
    const m = await draft(w);
    expect(lists(m)).toEqual({ SERVICES: ['cl-visit'], TEAM: ['cl-doctor'], BRANCHES: ['cl-branch'] });
    await w.step('URL', { confirm: true });
    // V6 B15: the practitioner is held back until the owner approves the affiliation
    await expect(w.step('PREVIEW_PUBLISH', { publish: true, publishKey: 'publish-key-b08b-0' })).rejects.toMatchObject({ detail: { blockers: [{ code: 'PRACTITIONER_NOT_APPROVED', path: 'cl-doctor' }] } });
    const asked = await w.governance.requestAffiliation(w.owner, w.site.siteId, 'cl-doctor');
    await w.governance.decideAffiliation(w.owner, w.site.siteId, { ref: 'cl-doctor', decision: 'APPROVE', expectedVersion: asked.version });
    await w.step('PREVIEW_PUBLISH', { publish: true, publishKey: 'publish-key-b08b-1' });
    const live = (await w.engine.publicProjection(w.site.siteId))!;
    const page = toPageContent(composeRoutes(live, ITEMS, null), ITEMS);
    const items = (slug: string) => page.pages.find((p) => p.slug === slug)!.sections.flatMap((s) => s.items ?? []).map((i) => i.en);
    expect(items('doctors')).toEqual(['Dr Sample']);
    expect(items('branches')).toEqual(['Main']);
    expect(items('clinics')).toEqual(['Visit']);
    // nothing on the page is clickable by ref: visitors get labels only, the journey uses the adapter's own catalogue
    expect(JSON.stringify(page)).not.toMatch(/cl-(visit|doctor|branch)/);
  });
  it('adds no empty section, so /doctors and /branches do not appear', async () => {
    const w = await setup();
    await w.step('OFFERINGS', { refs: ['cl-visit'] });
    expect(lists(await draft(w))).toEqual({ SERVICES: ['cl-visit'] });
  });
  it('choosing only a branch leaves no services section', async () => {
    const w = await setup();
    await w.step('OFFERINGS', { refs: ['cl-branch'] });
    expect(lists(await draft(w))).toEqual({ BRANCHES: ['cl-branch'] });
  });
  it('still refuses an ineligible ref and writes nothing', async () => {
    const w = await setup();
    await expect(w.step('OFFERINGS', { refs: ['cl-doctor', 'cl-stranger'] })).rejects.toBeInstanceOf(SitesError);
    expect(lists(await draft(w))).toEqual({});
  });
});
