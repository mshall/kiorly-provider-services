import { presetModel, validateSiteModel, type Page, type PresetSeed, type SiteModel } from '../provider-sites/provider-sites-public';
import { NURSING_ROUTES } from './nursing-site-core';
import { nursingPresetDraft } from '../i18n/provider-copy';

/** The modules a Nursing site may embed, in order of the home-care journey. Registered in MODULE_REGISTRY (site-model.ts). */
export const NURSING_MODULES = ['nursing.visit_request', 'nursing.coverage', 'nursing.packages', 'nursing.family_request'] as const;

/**
 * The dedicated Nursing quick-launch model: a HOME-CARE site (services, areas covered, price and travel fee, recurring visits and packages, a visit request and a request for a
 * family member), never a practitioner profile. It is built on the engine preset, so it is valid for the engine, and it is checked here again: a Nursing preset that
 * the engine would refuse, or that lacks a Nursing page, throws at build time of the preset rather than at publish time of an owner.
 * Content refs stay empty: the owner picks the eligible services in the workspace; prices, coverage and availability are always fetched live from the provider.
 */
export function nursingPresetModel(seed: PresetSeed): SiteModel {
  const base = presetModel('NURSING', seed);
  // fr/es copy is MACHINE_DRAFT (provider-copy.ts) and is emitted only when the site model already enables that locale; the
  // default preset locales are ['ar', 'en'], so the seeded model is unchanged unless the owner opts the site into fr/es.
  const t = (en: string, ar: string) => ({
    en, ar,
    ...(base.locales.includes('fr') ? { fr: nursingPresetDraft(en, 'fr') ?? en } : {}),
    ...(base.locales.includes('es') ? { es: nursingPresetDraft(en, 'es') ?? en } : {}),
  });
  const pages: Page[] = [
    { pageId: 'pg-home', slug: '', titleI18n: seed.displayNameI18n, visible: true, sections: [
      { sectionId: 'sc-hero', type: 'HERO', titleI18n: seed.displayNameI18n, bodyI18n: t('Qualified nurses at your door', 'تمريض مؤهل في بيتك') },
      { sectionId: 'sc-services', type: 'MODULE', moduleRef: 'nursing.visit_request', titleI18n: t('Home care services', 'خدمات الرعاية المنزلية') },
      { sectionId: 'sc-cta', type: 'CTA', moduleRef: 'nursing.visit_request', ctaLabelI18n: t('Request a home visit', 'اطلب زيارة منزلية') },
    ] },
    { pageId: 'pg-services', slug: 'services', titleI18n: t('Services and prices', 'الخدمات والأسعار'), visible: true, sections: [
      { sectionId: 'sc-svc-list', type: 'MODULE', moduleRef: 'nursing.visit_request', titleI18n: t('What we do at home', 'ما نقدمه في المنزل') },
      { sectionId: 'sc-svc-cta', type: 'CTA', moduleRef: 'nursing.visit_request', ctaLabelI18n: t('Request a home visit', 'اطلب زيارة منزلية') },
    ] },
    { pageId: 'pg-coverage', slug: 'coverage', titleI18n: t('Areas we cover', 'المناطق التي نغطيها'), visible: true, sections: [
      { sectionId: 'sc-coverage', type: 'MODULE', moduleRef: 'nursing.coverage', titleI18n: t('Check your area', 'تأكد من منطقتك') },
      { sectionId: 'sc-hours', type: 'HOURS', titleI18n: t('Visit hours', 'مواعيد الزيارات') },
    ] },
    { pageId: 'pg-packages', slug: 'packages', titleI18n: t('Packages and recurring visits', 'الباقات والزيارات المتكررة'), visible: true, sections: [
      { sectionId: 'sc-packages', type: 'MODULE', moduleRef: 'nursing.packages', titleI18n: t('Visit packages', 'باقات الزيارات') },
    ] },
    { pageId: 'pg-request', slug: 'request', titleI18n: t('Request a visit', 'اطلب زيارة'), visible: true, sections: [
      { sectionId: 'sc-request', type: 'MODULE', moduleRef: 'nursing.visit_request', titleI18n: t('Tell us your area and preferred time', 'أخبرنا بمنطقتك والوقت المناسب') },
      { sectionId: 'sc-faq', type: 'FAQ', titleI18n: t('Good to know', 'معلومات مفيدة'), faq: [
        { qI18n: t('Is my request a confirmed visit?', 'هل طلبي زيارة مؤكدة؟'), aI18n: t('No. A request is reviewed first, then a nurse accepts it, then you confirm.', 'لا. يُراجَع الطلب أولاً ثم تقبله ممرضة ثم تؤكد أنت.') },
        { qI18n: t('Where do I give my address?', 'أين أكتب عنواني؟'), aI18n: t('Only in the secure Kiorly page after you send the request, never on this page.', 'فقط في صفحة كيورلي الآمنة بعد إرسال الطلب وليس في هذه الصفحة.') },
      ] },
    ] },
    { pageId: 'pg-family', slug: 'family', titleI18n: t('Request for a family member', 'طلب لأحد أفراد الأسرة'), visible: true, sections: [
      { sectionId: 'sc-family', type: 'MODULE', moduleRef: 'nursing.family_request', titleI18n: t('Sign in to request for a family member', 'سجّل الدخول للطلب لأحد أفراد أسرتك') },
    ] },
  ];
  const model: SiteModel = {
    ...base, pages,
    products: [{ product: 'NURSING', enabled: true, visibility: 'PUBLIC', routePrefix: '/nursing', moduleRefs: [...NURSING_MODULES, 'platform.portal_handoff'] }],
    theme: { ...base.theme, templateId: 'tpl-nursing-calm-v1' },
  };
  const issues = validateSiteModel(model);
  if (issues.length) throw new Error(`Nursing preset invalid: ${issues.map((i) => `${i.path}:${i.code}`).join(', ')}`);
  return model;
}
