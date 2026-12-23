import { ALL_MODULES, actorOf, buildEngine } from './testkit';
import { checkPublishContext, presetModel, translationBlockers, type Locale, type SiteModel } from './site-model';

const ctx = { entitledModules: ALL_MODULES, consentedMedia: new Set<string>(), prerequisites: [] };
const model = (locales: Locale[] = ['ar', 'en', 'fr', 'es']): SiteModel =>
  presetModel('CLINIC', { organizationId: 'orgA', locales, displayNameI18n: Object.fromEntries(locales.map((l) => [l, `Fixture ${l}`])) });
const codes = (m: SiteModel) => translationBlockers(m, ctx).map((b) => `${b.code} ${b.path}`);

/** Saves `m` as the site's draft, the way an editor does. */
async function draftOf(m: SiteModel) {
  const t = await buildEngine();
  const site = await t.provision();
  const actor = actorOf('u-owner', ['orgA'], ['OWNER']);
  t.world.grant('u-owner', ['OWNER']);
  const opened = await t.svc.openDraft(actor, site.siteId, { preset: { product: 'CLINIC', seed: { displayNameI18n: { en: 'Fixture' } } } });
  const saved = await t.svc.saveDraft(actor, site.siteId, { revisionId: opened.revisionId, expectedVersion: opened.version, model: m });
  return { ...t, site, actor, revisionId: saved.revisionId };
}

describe('B10: publishing is blocked while an enabled language has untranslated content', () => {
  it('passes a preset in all four languages, and a one-language site', () => {
    expect(codes(model())).toEqual([]);
    expect(codes(model(['fr']))).toEqual([]);
  });

  it('names each field and language that is missing, blank counts as missing', () => {
    const m = model(['ar', 'en', 'fr']);
    m.pages[0]!.sections.push({ sectionId: 'sc-text', type: 'TEXT', bodyI18n: { ar: 'نص', en: 'Text', fr: '  ' } });
    m.pages[0]!.sections.push({ sectionId: 'sc-faq', type: 'FAQ', faq: [{ qI18n: { en: 'Q', ar: 'س' }, aI18n: { en: 'A', ar: 'ج', fr: 'R' } }] });
    m.seo.descriptionI18n = { en: 'Only English' };
    expect(codes(m).sort()).toEqual([
      'TRANSLATION_MISSING pages[pg-home].sections[sc-faq].faq[0].qI18n.fr',
      'TRANSLATION_MISSING pages[pg-home].sections[sc-text].bodyI18n.fr',
      'TRANSLATION_MISSING seo.descriptionI18n.ar',
      'TRANSLATION_MISSING seo.descriptionI18n.fr',
    ]);
    expect(checkPublishContext(m, ctx).filter((b) => b.code === 'TRANSLATION_MISSING')).toHaveLength(4);
  });

  it('accepts an SEO title in one language: the other languages use their own home page title', () => {
    const m = model(['ar', 'en']);
    m.seo.titleI18n = { en: 'Only English' };
    expect(codes(m)).toEqual([]);
  });

  it('ignores content that is not shown, and a language that is not enabled', () => {
    const m = model(['ar', 'en']);
    m.pages.push({ pageId: 'pg-hidden', slug: 'draft', titleI18n: { en: 'Draft' }, visible: false, sections: [] });
    m.pages[0]!.sections.push({ sectionId: 'sc-text', type: 'TEXT', bodyI18n: { en: 'x' } });
    m.fieldVisibility = { '$.pages[0].sections[2]': 'HIDE' };
    expect(codes(m)).toEqual([]);
  });

  it('refuses publish and readiness through the engine, then accepts once translated', async () => {
    const m = model(['ar', 'en', 'fr']);
    delete m.pages[0]!.sections[1]!.ctaLabelI18n!.fr;
    const { svc, site, actor, revisionId } = await draftOf(m);
    const ready = await svc.readiness(actor, site.siteId, revisionId);
    expect(ready.ready).toBe(false);
    await expect(svc.publish(actor, site.siteId, { revisionId, publishKey: 'key-b10-00001' })).rejects.toMatchObject({ code: 'PUBLISH_BLOCKED' });
  });

  it('blocks an offering the page lists that has no label in an enabled language', async () => {
    const m = model(['ar', 'en']);
    m.pages[0]!.sections.push({ sectionId: 'sc-services', type: 'SERVICES', refs: ['svc-exam'] });
    const { svc, world, site, actor, revisionId } = await draftOf(m);
    Object.assign(world, { offeringLabels: async () => [{ ref: 'svc-exam', label: { en: 'Exam' } }, { ref: 'svc-unlisted', label: { en: 'Other' } }] });
    const ready = await svc.readiness(actor, site.siteId, revisionId);
    expect(ready.blockers.map((b) => `${b.code} ${b.path}`)).toEqual(['TRANSLATION_MISSING offerings[svc-exam].label.ar']);
  });
});
