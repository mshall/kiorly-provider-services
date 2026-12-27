import type { SiteProjection } from '../provider-site-seo/provider-site-seo-public';
import type { I18nText, Offering, PublicProjection } from '../provider-sites/provider-sites-public';

/**
 * Pure mapping of the engine's public projection into (a) what the SEO layer needs and (b) what the public page renderer may see.
 * The content is an explicit allowlist: ids, media/consent references, refs, module controls and organisation identity never leave the service.
 */
export interface PageContent {
  defaultLocale: PublicProjection['defaultLocale'];
  locales: PublicProjection['locales'];
  name: I18nText;
  palette: PublicProjection['theme']['palette'];
  radius: PublicProjection['theme']['radius'];
  pages: Array<{ slug: string; titleI18n: I18nText; sections: PageSection[] }>;
  contact: PublicProjection['contact'];
}
export interface PageSection {
  type: PublicProjection['pages'][number]['sections'][number]['type'];
  titleI18n?: I18nText;
  bodyI18n?: I18nText;
  faq?: Array<{ qI18n: I18nText; aI18n: I18nText }>;
  ctaLabelI18n?: I18nText;
  /** Public labels of the section's referenced offerings (only those the product system says are eligible for public display). */
  items?: I18nText[];
}

const siteName = (p: PublicProjection): I18nText => {
  const home = p.pages.find((x) => x.slug === '');
  return Object.fromEntries(p.locales.map((l) => [l, p.seo.titleI18n[l]?.trim() || home?.titleI18n[l]?.trim() || ''] as const).filter(([, v]) => v !== ''));
};

/** A language is offered for a page only when the page really has a title in it (no dead alternates). */
export function toSeoProjection(p: PublicProjection): SiteProjection {
  const name = siteName(p);
  const vertical = p.products[0]?.product ?? 'CLINIC';
  return {
    siteId: p.siteId,
    publicationVersion: p.publicationVersion,
    defaultLocale: p.defaultLocale,
    pages: p.pages.map((pg) => ({
      path: pg.slug === '' ? '' : `/${pg.slug}`,
      locales: p.locales.filter((l) => !!pg.titleI18n[l]?.trim()),
      noindex: p.seo.indexing === 'NOINDEX',
      // the home page takes the owner's SEO title when there is one
      title: pg.slug === '' ? { ...pg.titleI18n, ...name } : pg.titleI18n,
      description: pg.slug === '' ? p.seo.descriptionI18n : {},
    })),
    profiles: Object.fromEntries(
      p.locales.filter((l) => !!name[l]).map((l) => [l, { vertical, name: name[l]!, description: p.seo.descriptionI18n[l], telephone: p.contact.phone ?? undefined }]),
    ),
  };
}

export function toPageContent(p: PublicProjection, offerings: readonly Offering[]): PageContent {
  const labels = new Map(offerings.map((o) => [o.ref, o.label]));
  return {
    defaultLocale: p.defaultLocale,
    locales: p.locales,
    name: siteName(p),
    palette: { primary: p.theme.palette.primary, accent: p.theme.palette.accent, surface: p.theme.palette.surface, text: p.theme.palette.text },
    radius: p.theme.radius,
    pages: p.pages.map((pg) => ({
      slug: pg.slug,
      titleI18n: pg.titleI18n,
      sections: pg.sections.map((s): PageSection => {
        const items = (s.refs ?? []).flatMap((r) => (labels.has(r) ? [labels.get(r)!] : []));
        return {
          type: s.type,
          ...(s.titleI18n && { titleI18n: s.titleI18n }),
          ...(s.bodyI18n && { bodyI18n: s.bodyI18n }),
          ...(s.faq && { faq: s.faq.map((f) => ({ qI18n: f.qI18n, aI18n: f.aI18n })) }),
          ...(s.ctaLabelI18n && { ctaLabelI18n: s.ctaLabelI18n }),
          ...(items.length > 0 && { items }),
        };
      }),
    })),
    contact: { phone: p.contact.phone, whatsapp: p.contact.whatsapp, email: p.contact.email, mapUrl: p.contact.mapUrl },
  };
}
