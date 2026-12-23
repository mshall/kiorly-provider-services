// Ported from kiorly-marketplace apps/web/src/provider-site at 925dac24 (W98, gap G2 bootstrap). The Marketplace copy is removed in the follow-up PR (S3).
/**
 * What `GET /api/v1/public/provider-sites/page` of provider-services answers (its docs/PROVIDER_SITE_PAGE_CONTRACT.md), and the runtime check of it.
 * The renderer trusts nothing it did not check: an answer of an unexpected shape is no page.
 */
export type I18nText = Record<string, string | undefined>;

export interface PageSection {
  type: string;
  titleI18n?: I18nText;
  bodyI18n?: I18nText;
  faq?: Array<{ qI18n: I18nText; aI18n: I18nText }>;
  ctaLabelI18n?: I18nText;
  items?: I18nText[];
}
export interface PageContent {
  name: I18nText;
  palette: { primary: string; accent: string; surface: string; text: string };
  radius: string;
  pages: Array<{ slug: string; titleI18n: I18nText; sections: PageSection[] }>;
  contact: { phone: string | null; whatsapp: string | null; email: string | null; mapUrl: string | null };
}
export interface PageSeo {
  canonical: string;
  alternates: Array<{ hreflang: string; href: string }>;
  robotsMeta: string;
  locale: string;
  title: string;
  description: string;
  og: { url: string; title: string; description: string; image: string | null; locale: string; localeAlternates: string[]; siteName: string };
  jsonLd: unknown[];
}
export type PageAnswer =
  | { kind: "RENDER"; seo: PageSeo; content: PageContent }
  | { kind: "REDIRECT"; status: 301 | 302; location: string }
  | { kind: "NOT_SERVED"; status: 404 | 421 | 503 }
  | { kind: "NOT_FOUND" }
  | { kind: "PRIVATE" };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string";
const i18n = (v: unknown): v is I18nText => isObj(v) && Object.values(v).every(str);
const optI18n = (v: unknown) => v === undefined || i18n(v);
const nullableStr = (v: unknown) => v === null || str(v);
const list = (v: unknown, each: (x: unknown) => boolean) => Array.isArray(v) && v.every(each);

const section = (s: unknown) =>
  isObj(s) && str(s.type) && optI18n(s.titleI18n) && optI18n(s.bodyI18n) && optI18n(s.ctaLabelI18n) &&
  (s.items === undefined || list(s.items, i18n)) && (s.faq === undefined || list(s.faq, (f) => isObj(f) && i18n(f.qI18n) && i18n(f.aI18n)));
const content = (c: unknown) =>
  isObj(c) && i18n(c.name) && str(c.radius) &&
  isObj(c.palette) && [c.palette.primary, c.palette.accent, c.palette.surface, c.palette.text].every(str) &&
  list(c.pages, (p) => isObj(p) && str(p.slug) && i18n(p.titleI18n) && list(p.sections, section)) &&
  isObj(c.contact) && [c.contact.phone, c.contact.whatsapp, c.contact.email, c.contact.mapUrl].every(nullableStr);
const seo = (s: unknown) =>
  isObj(s) && [s.canonical, s.robotsMeta, s.locale, s.title, s.description].every(str) &&
  list(s.alternates, (a) => isObj(a) && str(a.hreflang) && str(a.href)) && Array.isArray(s.jsonLd) &&
  isObj(s.og) && [s.og.url, s.og.title, s.og.description, s.og.locale, s.og.siteName].every(str) && nullableStr(s.og.image) && list(s.og.localeAlternates, str);

export function parseAnswer(v: unknown): PageAnswer | null {
  if (!isObj(v)) return null;
  switch (v.kind) {
    case "RENDER": return seo(v.seo) && content(v.content) ? (v as unknown as PageAnswer) : null;
    case "REDIRECT": return (v.status === 301 || v.status === 302) && str(v.location) && /^https:\/\/[^\s\\]+$/.test(v.location) ? (v as unknown as PageAnswer) : null;
    case "NOT_SERVED": return v.status === 404 || v.status === 421 || v.status === 503 ? (v as unknown as PageAnswer) : null;
    case "NOT_FOUND": return { kind: "NOT_FOUND" };
    case "PRIVATE": return { kind: "PRIVATE" };
    default: return null;
  }
}
