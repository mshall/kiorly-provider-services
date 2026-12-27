import { createHash } from 'node:crypto';

/**
 * V6-B versioned site model (schema v1). Pure, no I/O.
 *
 * The model is the PRESENTATION layer of one provider site: which products it shows, which pages and sections, theme, and which product modules (booking, storefront, ...)
 * it embeds by reference. It never holds live prices, stock, availability, eligibility, results, balances or any patient data: product systems own those and the renderer
 * asks the vertical adapter at request time. Host-to-site mapping is NOT in the model: the V5-A registry is authoritative for hosts and the published revision.
 *
 * Content is a closed allowlist. Unknown keys, markup, script-like text, non-https links and secret/clinical-looking keys are rejected, not sanitised silently.
 */
export const SITE_MODEL_SCHEMA = 1;
export const SITE_MODEL_LIMITS = { pages: 30, sectionsPerPage: 40, textLen: 4000, shortLen: 200, refs: 200, faqItems: 40, locales: 4, modules: 40 } as const;

export const PRODUCTS = ['CLINIC', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY', 'NURSING'] as const;
export type ProductKey = (typeof PRODUCTS)[number];
export const LOCALES = ['ar', 'en', 'fr', 'es'] as const;
export type Locale = (typeof LOCALES)[number];
export type I18nText = Partial<Record<Locale, string>>;

/** Default public route prefix per product (V6 section 12). `/patient` is the trusted-auth handoff, never rendered content. */
export const PRODUCT_ROUTE_PREFIX: Record<ProductKey, string> = {
  CLINIC: '/clinics', PHARMACY: '/pharmacy', LAB: '/lab', DENTAL: '/dental', RADIOLOGY: '/radiology', NURSING: '/nursing',
};
export const EXTRA_ROUTE_PREFIXES = ['/doctors', '/branches'] as const;
export const PATIENT_HANDOFF_ROUTE = '/patient';
/**
 * ONE shared place for reserved public paths (V6A-P05). Legacy and platform paths found by the V6-A audit: Passport page `/p`, Clinic `/b`, Lab `/s`, QR `/q`, report/token pages
 * `/r /f /pay /check-in /form /rx /lab-order`, plus platform namespaces. A page slug may never equal one of these or one of the product prefixes.
 */
export const RESERVED_PATH_SEGMENTS: readonly string[] = [
  'p', 'b', 's', 'q', 'r', 'f', 'pay', 'check-in', 'form', 'rx', 'lab-order', 'api', 'admin', 'auth', 'login', 'logout', 'sitemap.xml', 'robots.txt', 'health', 'ready', '_next', 'assets', 'static', 'media',
  'patient', 'clinics', 'pharmacy', 'lab', 'dental', 'radiology', 'nursing', 'doctors', 'branches', 'preview', 'widget', 'webhooks',
];

/** Modules a site may embed. Each one is served by a vertical adapter (see adapter-contract.ts); an unregistered module is a publish blocker. */
export const MODULE_REGISTRY: Readonly<Record<string, { product: ProductKey | 'PLATFORM'; label: string }>> = {
  'clinic.booking': { product: 'CLINIC', label: 'Clinic booking' },
  'clinic.practitioners': { product: 'CLINIC', label: 'Practitioners' },
  'pharmacy.storefront': { product: 'PHARMACY', label: 'Pharmacy storefront' },
  'pharmacy.prescription_request': { product: 'PHARMACY', label: 'Prescription request' },
  'lab.booking': { product: 'LAB', label: 'Lab test booking' },
  'dental.request': { product: 'DENTAL', label: 'Dental appointment request' },
  'radiology.request': { product: 'RADIOLOGY', label: 'Radiology request' },
  'nursing.visit_request': { product: 'NURSING', label: 'Nursing visit request' },
  'nursing.coverage': { product: 'NURSING', label: 'Nursing coverage areas' },
  'nursing.packages': { product: 'NURSING', label: 'Nursing visit packages' },
  'nursing.family_request': { product: 'NURSING', label: 'Family member visit request' },
  'platform.portal_handoff': { product: 'PLATFORM', label: 'Patient portal handoff' },
};

export type SectionType = 'HERO' | 'TEXT' | 'SERVICES' | 'TEAM' | 'BRANCHES' | 'HOURS' | 'CONTACT' | 'FAQ' | 'GALLERY' | 'CTA' | 'MODULE';
export const SECTION_TYPES: readonly SectionType[] = ['HERO', 'TEXT', 'SERVICES', 'TEAM', 'BRANCHES', 'HOURS', 'CONTACT', 'FAQ', 'GALLERY', 'CTA', 'MODULE'];

export interface MediaRef { mediaId: string; /** Proof that publication of this asset is currently permitted (rights, consent). Re-checked at publish, rollback and render. */ consentRef: string; altI18n: I18nText }
export interface Section {
  sectionId: string;
  type: SectionType;
  titleI18n?: I18nText;
  bodyI18n?: I18nText;
  /** Opaque ids owned by the product system (services, practitioners, branches). Names, prices and availability are fetched live, never stored here. */
  refs?: string[];
  media?: MediaRef[];
  faq?: Array<{ qI18n: I18nText; aI18n: I18nText }>;
  /** MODULE and CTA: the module the section embeds or opens. */
  moduleRef?: string;
  ctaLabelI18n?: I18nText;
}
export interface Page { pageId: string; slug: string; titleI18n: I18nText; visible: boolean; sections: Section[] }
export interface ProductActivation { product: ProductKey; enabled: boolean; visibility: 'PUBLIC' | 'HIDDEN'; routePrefix: string; moduleRefs: string[] }
export interface Theme { templateId: string; palette: { primary: string; accent: string; surface: string; text: string }; fontPairId: string; logoMedia: MediaRef | null; radius: 'NONE' | 'SM' | 'MD' | 'LG' }
export interface Contact { phone: string | null; whatsapp: string | null; email: string | null; mapUrl: string | null }
export interface SiteModel {
  schemaVersion: typeof SITE_MODEL_SCHEMA;
  identity: { organizationId: string; facilityId: string | null; branchId: string | null };
  defaultLocale: Locale;
  locales: Locale[];
  products: ProductActivation[];
  theme: Theme;
  pages: Page[];
  contact: Contact;
  seo: { titleI18n: I18nText; descriptionI18n: I18nText; indexing: 'ALLOW' | 'NOINDEX' };
  /** Owner decision per field path: HIDE keeps the content in the draft but out of the public projection. Never grants disclosure. */
  fieldVisibility: Record<string, 'PUBLISH' | 'HIDE'>;
  /** V6-C: presentation-level booking and order controls. Optional so every v1 model stays valid. Ids point at objects owned by the product system; amounts, capacity and stock are never stored here. */
  controls?: SiteControls;
}
export const ACCEPT_MODES = ['INSTANT', 'REQUEST'] as const;
export interface ProductControls {
  /** How a patient request is accepted: confirmed on the spot, or received and answered by staff. The product system still decides eligibility. */
  acceptMode: (typeof ACCEPT_MODES)[number];
  leadTimeMinutes: number;
  maxAdvanceDays: number;
  pickup: boolean;
  delivery: boolean;
  /** Opaque ids from the product system. */
  deliveryAreaRefs: string[];
  paymentMethodRefs: string[];
  cancellationRuleRef: string | null;
  promotionRefs: string[];
  showPublishedReviews: boolean;
}
export type SiteControls = Partial<Record<ProductKey, ProductControls>>;
export const CONTROL_LIMITS = { leadTimeMinutes: 60 * 24 * 30, maxAdvanceDays: 365, refs: 50 } as const;

export interface Issue { path: string; code: string; detail?: string }

const ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const E164_RE = /^\+[1-9][0-9]{6,14}$/;
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/;
const MARKUP_RE = /<\s*\/?\s*[a-zA-Z!?]|javascript\s*:|data\s*:\s*text|vbscript\s*:|\bon[a-z]{3,}\s*=|&#x?[0-9a-f]+;|\u0000/i;
/** Keys that would carry live commercial data or sensitive records. The model must reference, not copy. */
const FORBIDDEN_KEY_RE = /(price|amount|fee|cost|stock|inventory|quantity|balance|available|slot|diagnos|prescri(?!ption_request)|mrn|nationalid|national_id|ssn|passport_number|insurancenumber|password|secret|token|apikey|api_key|credential|result|lab_value|patient(?!Handoff))/i;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function strictKeys(o: Record<string, unknown>, allowed: readonly string[], path: string, out: Issue[]): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) out.push({ path: `${path}.${k}`, code: FORBIDDEN_KEY_RE.test(k) ? 'FORBIDDEN_FIELD' : 'UNKNOWN_FIELD' });
  }
}
function text(v: unknown, path: string, max: number, out: Issue[], required = false): void {
  if (v === undefined || v === null) { if (required) out.push({ path, code: 'REQUIRED' }); return; }
  if (typeof v !== 'string') { out.push({ path, code: 'NOT_STRING' }); return; }
  if (required && !v.trim()) out.push({ path, code: 'REQUIRED' });
  if (v.length > max) out.push({ path, code: 'TOO_LONG' });
  if (MARKUP_RE.test(v)) out.push({ path, code: 'UNSAFE_MARKUP' });
}
function i18n(v: unknown, path: string, max: number, out: Issue[], required = false, locales: readonly string[] = LOCALES): void {
  if (v === undefined || v === null) { if (required) out.push({ path, code: 'REQUIRED' }); return; }
  if (!isObj(v)) { out.push({ path, code: 'NOT_OBJECT' }); return; }
  for (const k of Object.keys(v)) { if (!(LOCALES as readonly string[]).includes(k)) out.push({ path: `${path}.${k}`, code: 'UNKNOWN_LOCALE' }); else if (!locales.includes(k)) out.push({ path: `${path}.${k}`, code: 'LOCALE_NOT_ENABLED' }); else text(v[k], `${path}.${k}`, max, out); }
  if (required && Object.values(v).every((x) => typeof x !== 'string' || !x.trim())) out.push({ path, code: 'REQUIRED' });
}
function id(v: unknown, path: string, out: Issue[]): void { if (typeof v !== 'string' || !ID_RE.test(v)) out.push({ path, code: 'BAD_ID' }); }
function media(m: unknown, path: string, out: Issue[], locales: readonly string[]): void {
  if (!isObj(m)) { out.push({ path, code: 'NOT_OBJECT' }); return; }
  strictKeys(m, ['mediaId', 'consentRef', 'altI18n'], path, out);
  id(m.mediaId, `${path}.mediaId`, out);
  if (typeof m.consentRef !== 'string' || !ID_RE.test(m.consentRef)) out.push({ path: `${path}.consentRef`, code: 'MEDIA_CONSENT_MISSING' });
  i18n(m.altI18n, `${path}.altI18n`, SITE_MODEL_LIMITS.shortLen, out, true, locales);
}
/** https only; no credentials, no javascript/data schemes. */
function httpsUrl(v: unknown, path: string, out: Issue[]): void {
  if (v === null || v === undefined) return;
  if (typeof v !== 'string') { out.push({ path, code: 'NOT_STRING' }); return; }
  try { const u = new URL(v); if (u.protocol !== 'https:' || u.username || u.password) out.push({ path, code: 'URL_NOT_HTTPS' }); } catch { out.push({ path, code: 'URL_INVALID' }); }
}

/** Static validation of a model. Context-dependent checks (entitlements, consent still valid, prerequisites) are `checkPublishContext`. */
export function validateSiteModel(m: unknown): Issue[] {
  const out: Issue[] = [];
  if (!isObj(m)) return [{ path: '$', code: 'NOT_OBJECT' }];
  strictKeys(m, ['schemaVersion', 'identity', 'defaultLocale', 'locales', 'products', 'theme', 'pages', 'contact', 'seo', 'fieldVisibility', 'controls'], '$', out);
  if (m.schemaVersion !== SITE_MODEL_SCHEMA) out.push({ path: '$.schemaVersion', code: 'UNSUPPORTED_SCHEMA' });
  if (isObj(m.identity)) { strictKeys(m.identity, ['organizationId', 'facilityId', 'branchId'], '$.identity', out); id(m.identity.organizationId, '$.identity.organizationId', out); for (const k of ['facilityId', 'branchId']) if (m.identity[k] !== null && m.identity[k] !== undefined) id(m.identity[k], `$.identity.${k}`, out); } else out.push({ path: '$.identity', code: 'REQUIRED' });
  const locales = Array.isArray(m.locales) ? (m.locales as unknown[]).filter((l): l is string => typeof l === 'string') : [];
  if (!Array.isArray(m.locales) || locales.length === 0 || locales.length > SITE_MODEL_LIMITS.locales || locales.some((l) => !(LOCALES as readonly string[]).includes(l)) || new Set(locales).size !== locales.length) out.push({ path: '$.locales', code: 'BAD_LOCALES' });
  if (typeof m.defaultLocale !== 'string' || !locales.includes(m.defaultLocale)) out.push({ path: '$.defaultLocale', code: 'DEFAULT_LOCALE_NOT_ENABLED' });

  const prefixes = new Set<string>();
  if (!Array.isArray(m.products) || m.products.length === 0) out.push({ path: '$.products', code: 'REQUIRED' });
  else {
    const seen = new Set<string>();
    (m.products as unknown[]).forEach((p, i) => {
      const path = `$.products[${i}]`;
      if (!isObj(p)) { out.push({ path, code: 'NOT_OBJECT' }); return; }
      strictKeys(p, ['product', 'enabled', 'visibility', 'routePrefix', 'moduleRefs'], path, out);
      if (!(PRODUCTS as readonly string[]).includes(p.product as string)) out.push({ path: `${path}.product`, code: 'UNKNOWN_PRODUCT' });
      else if (seen.has(p.product as string)) out.push({ path: `${path}.product`, code: 'DUPLICATE_PRODUCT' }); else seen.add(p.product as string);
      if (typeof p.enabled !== 'boolean') out.push({ path: `${path}.enabled`, code: 'NOT_BOOLEAN' });
      if (p.visibility !== 'PUBLIC' && p.visibility !== 'HIDDEN') out.push({ path: `${path}.visibility`, code: 'BAD_VISIBILITY' });
      const known = [...Object.values(PRODUCT_ROUTE_PREFIX), ...EXTRA_ROUTE_PREFIXES] as string[];
      if (typeof p.routePrefix !== 'string' || !known.includes(p.routePrefix)) out.push({ path: `${path}.routePrefix`, code: 'ROUTE_PREFIX_NOT_ALLOWED' });
      else if (prefixes.has(p.routePrefix)) out.push({ path: `${path}.routePrefix`, code: 'ROUTE_PREFIX_DUPLICATE' }); else prefixes.add(p.routePrefix);
      if (!Array.isArray(p.moduleRefs) || p.moduleRefs.length > SITE_MODEL_LIMITS.modules) out.push({ path: `${path}.moduleRefs`, code: 'BAD_MODULES' });
      else (p.moduleRefs as unknown[]).forEach((r, j) => {
        const meta = typeof r === 'string' ? MODULE_REGISTRY[r] : undefined;
        if (!meta) out.push({ path: `${path}.moduleRefs[${j}]`, code: 'MODULE_UNREGISTERED' });
        else if (meta.product !== 'PLATFORM' && meta.product !== p.product) out.push({ path: `${path}.moduleRefs[${j}]`, code: 'MODULE_WRONG_PRODUCT' });
      });
    });
  }

  if (isObj(m.theme)) {
    const t = m.theme; strictKeys(t, ['templateId', 'palette', 'fontPairId', 'logoMedia', 'radius'], '$.theme', out);
    id(t.templateId, '$.theme.templateId', out); id(t.fontPairId, '$.theme.fontPairId', out);
    if (isObj(t.palette)) { strictKeys(t.palette, ['primary', 'accent', 'surface', 'text'], '$.theme.palette', out); for (const k of ['primary', 'accent', 'surface', 'text']) if (typeof t.palette[k] !== 'string' || !HEX_RE.test(t.palette[k] as string)) out.push({ path: `$.theme.palette.${k}`, code: 'BAD_COLOR' }); if (!out.some((x) => x.path.startsWith('$.theme.palette')) && contrast(t.palette.text as string, t.palette.surface as string) < 4.5) out.push({ path: '$.theme.palette', code: 'LOW_CONTRAST', detail: 'text on surface must reach 4.5:1' }); } else out.push({ path: '$.theme.palette', code: 'REQUIRED' });
    if (t.logoMedia !== null && t.logoMedia !== undefined) media(t.logoMedia, '$.theme.logoMedia', out, locales);
    if (!['NONE', 'SM', 'MD', 'LG'].includes(t.radius as string)) out.push({ path: '$.theme.radius', code: 'BAD_RADIUS' });
  } else out.push({ path: '$.theme', code: 'REQUIRED' });

  const pageSlugs = new Set<string>(); const sectionIds = new Set<string>(); const pageIds = new Set<string>();
  if (!Array.isArray(m.pages) || m.pages.length > SITE_MODEL_LIMITS.pages) out.push({ path: '$.pages', code: 'BAD_PAGES' });
  else (m.pages as unknown[]).forEach((pg, i) => {
    const path = `$.pages[${i}]`;
    if (!isObj(pg)) { out.push({ path, code: 'NOT_OBJECT' }); return; }
    strictKeys(pg, ['pageId', 'slug', 'titleI18n', 'visible', 'sections'], path, out);
    id(pg.pageId, `${path}.pageId`, out); if (typeof pg.pageId === 'string') { if (pageIds.has(pg.pageId)) out.push({ path: `${path}.pageId`, code: 'DUPLICATE_ID' }); pageIds.add(pg.pageId); }
    if (pg.slug !== '' && (typeof pg.slug !== 'string' || !SLUG_RE.test(pg.slug) || pg.slug.length > 60)) out.push({ path: `${path}.slug`, code: 'BAD_SLUG' });
    else if (typeof pg.slug === 'string') {
      if (RESERVED_PATH_SEGMENTS.includes(pg.slug)) out.push({ path: `${path}.slug`, code: 'SLUG_RESERVED' });
      if (pageSlugs.has(pg.slug)) out.push({ path: `${path}.slug`, code: 'SLUG_DUPLICATE' }); pageSlugs.add(pg.slug);
    }
    i18n(pg.titleI18n, `${path}.titleI18n`, SITE_MODEL_LIMITS.shortLen, out, true, locales);
    if (typeof pg.visible !== 'boolean') out.push({ path: `${path}.visible`, code: 'NOT_BOOLEAN' });
    if (!Array.isArray(pg.sections) || pg.sections.length > SITE_MODEL_LIMITS.sectionsPerPage) { out.push({ path: `${path}.sections`, code: 'BAD_SECTIONS' }); return; }
    (pg.sections as unknown[]).forEach((s, j) => {
      const sp = `${path}.sections[${j}]`;
      if (!isObj(s)) { out.push({ path: sp, code: 'NOT_OBJECT' }); return; }
      strictKeys(s, ['sectionId', 'type', 'titleI18n', 'bodyI18n', 'refs', 'media', 'faq', 'moduleRef', 'ctaLabelI18n'], sp, out);
      id(s.sectionId, `${sp}.sectionId`, out); if (typeof s.sectionId === 'string') { if (sectionIds.has(s.sectionId)) out.push({ path: `${sp}.sectionId`, code: 'DUPLICATE_ID' }); sectionIds.add(s.sectionId); }
      if (!(SECTION_TYPES as readonly string[]).includes(s.type as string)) out.push({ path: `${sp}.type`, code: 'UNKNOWN_SECTION_TYPE' });
      i18n(s.titleI18n, `${sp}.titleI18n`, SITE_MODEL_LIMITS.shortLen, out, false, locales); i18n(s.bodyI18n, `${sp}.bodyI18n`, SITE_MODEL_LIMITS.textLen, out, false, locales); i18n(s.ctaLabelI18n, `${sp}.ctaLabelI18n`, SITE_MODEL_LIMITS.shortLen, out, false, locales);
      if (s.refs !== undefined) { if (!Array.isArray(s.refs) || s.refs.length > SITE_MODEL_LIMITS.refs) out.push({ path: `${sp}.refs`, code: 'BAD_REFS' }); else (s.refs as unknown[]).forEach((r, k) => id(r, `${sp}.refs[${k}]`, out)); }
      if (s.media !== undefined) { if (!Array.isArray(s.media) || s.media.length > SITE_MODEL_LIMITS.refs) out.push({ path: `${sp}.media`, code: 'BAD_MEDIA' }); else (s.media as unknown[]).forEach((x, k) => media(x, `${sp}.media[${k}]`, out, locales)); }
      if (s.faq !== undefined) { if (!Array.isArray(s.faq) || s.faq.length > SITE_MODEL_LIMITS.faqItems) out.push({ path: `${sp}.faq`, code: 'BAD_FAQ' }); else (s.faq as unknown[]).forEach((f, k) => { if (!isObj(f)) { out.push({ path: `${sp}.faq[${k}]`, code: 'NOT_OBJECT' }); return; } strictKeys(f, ['qI18n', 'aI18n'], `${sp}.faq[${k}]`, out); i18n(f.qI18n, `${sp}.faq[${k}].qI18n`, SITE_MODEL_LIMITS.shortLen, out, true, locales); i18n(f.aI18n, `${sp}.faq[${k}].aI18n`, SITE_MODEL_LIMITS.textLen, out, true, locales); }); }
      if (s.type === 'MODULE' || s.type === 'CTA') { if (typeof s.moduleRef !== 'string' || !MODULE_REGISTRY[s.moduleRef]) out.push({ path: `${sp}.moduleRef`, code: 'MODULE_UNREGISTERED' }); }
      else if (s.moduleRef !== undefined) out.push({ path: `${sp}.moduleRef`, code: 'MODULE_ONLY_ON_MODULE_OR_CTA' });
      if (s.type === 'CTA' && !hasText(s.ctaLabelI18n)) out.push({ path: `${sp}.ctaLabelI18n`, code: 'CTA_LABEL_REQUIRED' });
      if ((s.type === 'SERVICES' || s.type === 'TEAM' || s.type === 'BRANCHES') && (!Array.isArray(s.refs) || s.refs.length === 0)) out.push({ path: `${sp}.refs`, code: 'REFS_REQUIRED' });
    });
  });

  if (isObj(m.contact)) {
    const c = m.contact; strictKeys(c, ['phone', 'whatsapp', 'email', 'mapUrl'], '$.contact', out);
    for (const k of ['phone', 'whatsapp']) if (c[k] !== null && c[k] !== undefined && (typeof c[k] !== 'string' || !E164_RE.test(c[k] as string))) out.push({ path: `$.contact.${k}`, code: 'BAD_PHONE' });
    if (c.email !== null && c.email !== undefined && (typeof c.email !== 'string' || !EMAIL_RE.test(c.email))) out.push({ path: '$.contact.email', code: 'BAD_EMAIL' });
    httpsUrl(c.mapUrl, '$.contact.mapUrl', out);
  } else out.push({ path: '$.contact', code: 'REQUIRED' });
  if (isObj(m.seo)) { strictKeys(m.seo, ['titleI18n', 'descriptionI18n', 'indexing'], '$.seo', out); i18n(m.seo.titleI18n, '$.seo.titleI18n', 70, out, false, locales); i18n(m.seo.descriptionI18n, '$.seo.descriptionI18n', 200, out, false, locales); if (m.seo.indexing !== 'ALLOW' && m.seo.indexing !== 'NOINDEX') out.push({ path: '$.seo.indexing', code: 'BAD_INDEXING' }); } else out.push({ path: '$.seo', code: 'REQUIRED' });
  if (isObj(m.fieldVisibility)) { for (const [k, v] of Object.entries(m.fieldVisibility)) if ((v !== 'PUBLISH' && v !== 'HIDE') || !k.startsWith('$.') || k.length > 200) out.push({ path: `$.fieldVisibility.${k.slice(0, 40)}`, code: 'BAD_VISIBILITY_ENTRY' }); } else out.push({ path: '$.fieldVisibility', code: 'REQUIRED' });
  if (m.controls !== undefined) validateControls(m.controls, out);
  return out;
}
function validateControls(c: unknown, out: Issue[]): void {
  if (!isObj(c)) { out.push({ path: '$.controls', code: 'NOT_OBJECT' }); return; }
  for (const [prod, v] of Object.entries(c)) {
    const path = `$.controls.${prod}`;
    if (!(PRODUCTS as readonly string[]).includes(prod)) { out.push({ path, code: 'UNKNOWN_PRODUCT' }); continue; }
    if (!isObj(v)) { out.push({ path, code: 'NOT_OBJECT' }); continue; }
    strictKeys(v, ['acceptMode', 'leadTimeMinutes', 'maxAdvanceDays', 'pickup', 'delivery', 'deliveryAreaRefs', 'paymentMethodRefs', 'cancellationRuleRef', 'promotionRefs', 'showPublishedReviews'], path, out);
    if (!(ACCEPT_MODES as readonly string[]).includes(v.acceptMode as string)) out.push({ path: `${path}.acceptMode`, code: 'BAD_ACCEPT_MODE' });
    const intIn = (k: 'leadTimeMinutes' | 'maxAdvanceDays') => { const n = v[k]; if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > CONTROL_LIMITS[k]) out.push({ path: `${path}.${k}`, code: 'OUT_OF_RANGE' }); };
    intIn('leadTimeMinutes'); intIn('maxAdvanceDays');
    for (const k of ['pickup', 'delivery', 'showPublishedReviews']) if (typeof v[k] !== 'boolean') out.push({ path: `${path}.${k}`, code: 'NOT_BOOLEAN' });
    for (const k of ['deliveryAreaRefs', 'paymentMethodRefs', 'promotionRefs']) { const a = v[k]; if (!Array.isArray(a) || a.length > CONTROL_LIMITS.refs) out.push({ path: `${path}.${k}`, code: 'BAD_REFS' }); else a.forEach((r, i) => id(r, `${path}.${k}[${i}]`, out)); }
    if (v.cancellationRuleRef !== null && v.cancellationRuleRef !== undefined) id(v.cancellationRuleRef, `${path}.cancellationRuleRef`, out); else if (v.cancellationRuleRef === undefined) out.push({ path: `${path}.cancellationRuleRef`, code: 'REQUIRED' });
    if (v.delivery === true && prod !== 'PHARMACY' && prod !== 'LAB' && prod !== 'NURSING') out.push({ path: `${path}.delivery`, code: 'DELIVERY_NOT_FOR_PRODUCT' });
  }
}
const hasText = (v: unknown): boolean => isObj(v) && Object.values(v).some((x) => typeof x === 'string' && x.trim().length > 0);

function lum(hex: string): number { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
export function contrast(a: string, b: string): number { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }

// ───────────── canonical form, hash, diff ─────────────
function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]));
  return v;
}
export const canonicalJson = (m: unknown): string => JSON.stringify(sortDeep(m));
export const contentHash = (m: unknown): string => createHash('sha256').update(canonicalJson(m)).digest('hex');

/** Change comparison between two models: list of leaf paths that differ (added, removed or changed). Arrays of objects with an id field compare by id. */
export function diffModels(a: unknown, b: unknown, path = '$', out: Array<{ path: string; change: 'ADDED' | 'REMOVED' | 'CHANGED' }> = []): Array<{ path: string; change: 'ADDED' | 'REMOVED' | 'CHANGED' }> {
  if (Array.isArray(a) && Array.isArray(b)) {
    const key = (x: unknown): string | null => (isObj(x) ? ((x.pageId ?? x.sectionId ?? x.product ?? x.mediaId) as string | undefined) ?? null : null);
    if (a.every((x) => key(x)) && b.every((x) => key(x))) {
      const am = new Map(a.map((x) => [key(x) as string, x])); const bm = new Map(b.map((x) => [key(x) as string, x]));
      for (const [k, v] of am) bm.has(k) ? diffModels(v, bm.get(k), `${path}[${k}]`, out) : out.push({ path: `${path}[${k}]`, change: 'REMOVED' });
      for (const k of bm.keys()) if (!am.has(k)) out.push({ path: `${path}[${k}]`, change: 'ADDED' });
      return out;
    }
    if (canonicalJson(a) !== canonicalJson(b)) out.push({ path, change: 'CHANGED' });
    return out;
  }
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a)) out.push({ path: `${path}.${k}`, change: 'ADDED' }); else if (!(k in b)) out.push({ path: `${path}.${k}`, change: 'REMOVED' }); else diffModels(a[k], b[k], `${path}.${k}`, out);
    }
    return out;
  }
  if (canonicalJson(a) !== canonicalJson(b)) out.push({ path, change: 'CHANGED' });
  return out;
}

// ───────────── publish-time context ─────────────
export interface PublishContext {
  /** Modules the organisation is currently entitled to and whose product is live (server-side truth). */
  entitledModules: ReadonlySet<string>;
  /** Media ids whose publication rights/consent are valid right now. */
  consentedMedia: ReadonlySet<string>;
  /** Blockers from the profile: e.g. PROFILE_NOT_VERIFIED. Each carries a fix link key for the editor. */
  prerequisites: ReadonlyArray<{ code: string; fixLink: string }>;
  /** V6 B15: practitioner refs whose affiliation is approved right now. Absent = none: a practitioner is never public by default. */
  approvedPractitioners?: ReadonlySet<string>;
  /** Every ref the product systems know to be a practitioner, so one placed outside a TEAM section is held back too. */
  practitionerRefs?: ReadonlySet<string>;
}
export interface Blocker { code: string; path?: string; fixLink?: string }

export function mediaOf(m: SiteModel): Array<{ path: string; media: MediaRef }> {
  const r: Array<{ path: string; media: MediaRef }> = [];
  if (m.theme.logoMedia) r.push({ path: '$.theme.logoMedia', media: m.theme.logoMedia });
  m.pages.forEach((p, i) => p.sections.forEach((s, j) => (s.media ?? []).forEach((x, k) => r.push({ path: `$.pages[${i}].sections[${j}].media[${k}]`, media: x }))));
  return r;
}
/** Context-dependent checks. Run at publish and rollback (entitlements and consents are re-evaluated, never trusted from the old revision). */
export function checkPublishContext(m: SiteModel, ctx: PublishContext): Blocker[] {
  const b: Blocker[] = ctx.prerequisites.map((p) => ({ code: p.code, fixLink: p.fixLink }));
  const enabled = m.products.filter((p) => p.enabled);
  if (enabled.length === 0) b.push({ code: 'NO_ENABLED_PRODUCT', fixLink: 'my-website/products' });
  for (const p of m.products) if (p.enabled) for (const r of p.moduleRefs) if (!ctx.entitledModules.has(r)) b.push({ code: 'MODULE_NOT_ENTITLED', path: `${p.product}:${r}`, fixLink: `my-website/modules/${r}` });
  const embedded = new Set(m.products.filter((p) => p.enabled).flatMap((p) => p.moduleRefs));
  m.pages.forEach((pg, i) => pg.sections.forEach((s, j) => { if (s.moduleRef && MODULE_REGISTRY[s.moduleRef]?.product !== 'PLATFORM' && !embedded.has(s.moduleRef)) b.push({ code: 'MODULE_NOT_ACTIVATED', path: `$.pages[${i}].sections[${j}].moduleRef`, fixLink: 'my-website/products' }); }));
  for (const x of mediaOf(m)) if (!ctx.consentedMedia.has(x.media.mediaId)) b.push({ code: 'MEDIA_CONSENT_NOT_CURRENT', path: x.path, fixLink: `my-website/media/${x.media.mediaId}` });
  return [...b, ...affiliationBlockers(m, ctx), ...translationBlockers(m, ctx)];
}
/** One blocker per practitioner a visible section would show without an approved affiliation. */
export function affiliationBlockers(m: SiteModel, ctx: Pick<PublishContext, 'approvedPractitioners' | 'practitionerRefs'>): Blocker[] {
  const out = new Map<string, Blocker>();
  m.pages.forEach((pg, i) => pg.sections.forEach((s, j) => {
    if (!pg.visible || hiddenPath(m, `$.pages[${i}]`) || hiddenPath(m, `$.pages[${i}].sections[${j}]`)) return;
    for (const r of s.refs ?? []) if ((s.type === 'TEAM' || ctx.practitionerRefs?.has(r)) && !ctx.approvedPractitioners?.has(r) && !out.has(r)) out.set(r, { code: 'PRACTITIONER_NOT_APPROVED', path: r, fixLink: 'my-website/practitioners' });
  }));
  return [...out.values()];
}

// ───────────── translation completeness ─────────────
/** One blocker per enabled language that has no text where some language has it. Text empty in every language is left to the required-field rules. */
export function missingTranslations(locales: readonly Locale[], v: I18nText | undefined, path: string): Blocker[] {
  const has = (l: Locale) => !!v?.[l]?.trim();
  if (!LOCALES.some(has)) return [];
  return locales.filter((l) => !has(l)).map((l) => ({ code: 'TRANSLATION_MISSING', path: `${path}.${l}`, fixLink: 'my-website/pages' }));
}
/**
 * Publishing is blocked while an enabled language has untranslated public content. Only what would be shown is checked (the public projection), so hidden pages,
 * hidden sections and switched-off products never block. It cannot tell whether a text is really in that language, only that it is there.
 */
export function translationBlockers(m: SiteModel, ctx: ProjectionContext): Blocker[] {
  const p = projectPublic(m, { siteId: '-', revisionNumber: 0, publicationVersion: 0 }, ctx);
  const out: Blocker[] = [];
  const need = (v: I18nText | undefined, path: string) => out.push(...missingTranslations(p.locales, v, path));
  if (p.theme.logoMedia) need(p.theme.logoMedia.altI18n, 'theme.logoMedia.altI18n');
  // the SEO title falls back to the home page title of the SAME language (checked below), so it only counts when there is no home page
  if (!p.pages.some((x) => x.slug === '')) need(p.seo.titleI18n, 'seo.titleI18n');
  need(p.seo.descriptionI18n, 'seo.descriptionI18n');
  for (const pg of p.pages) {
    need(pg.titleI18n, `pages[${pg.pageId}].titleI18n`);
    for (const s of pg.sections) {
      const at = `pages[${pg.pageId}].sections[${s.sectionId}]`;
      need(s.titleI18n, `${at}.titleI18n`); need(s.bodyI18n, `${at}.bodyI18n`); need(s.ctaLabelI18n, `${at}.ctaLabelI18n`);
      (s.faq ?? []).forEach((f, k) => { need(f.qI18n, `${at}.faq[${k}].qI18n`); need(f.aI18n, `${at}.faq[${k}].aI18n`); });
      (s.media ?? []).forEach((x, k) => need(x.altI18n, `${at}.media[${k}].altI18n`));
    }
  }
  return out;
}

// ───────────── public projection ─────────────
export interface PublicProjection {
  schemaVersion: 1;
  siteId: string; revisionNumber: number; publicationVersion: number;
  defaultLocale: Locale; locales: Locale[];
  theme: Omit<Theme, 'logoMedia'> & { logoMedia: MediaRef | null };
  products: Array<{ product: ProductKey; routePrefix: string; moduleRefs: string[] }>;
  pages: Array<Pick<Page, 'pageId' | 'slug' | 'titleI18n'> & { sections: Section[] }>;
  contact: Contact;
  seo: SiteModel['seo'];
  /** Controls of enabled, public products only (product systems still enforce them server-side). */
  controls: SiteControls;
  /** Where the sign-in and private records live; the renderer must route to the trusted origin, never render private content. */
  portalHandoff: { route: typeof PATIENT_HANDOFF_ROUTE; enabled: boolean };
}
const hiddenPath = (m: SiteModel, path: string): boolean => Object.entries(m.fieldVisibility).some(([k, v]) => v === 'HIDE' && (path === k || path.startsWith(`${k}.`) || path.startsWith(`${k}[`)));

export type ProjectionContext = Pick<PublishContext, 'entitledModules' | 'consentedMedia' | 'approvedPractitioners' | 'practitionerRefs'>;
/** Removes practitioners without an approved affiliation. A TEAM section left with nobody is dropped whole, title, text and pictures included. */
function approvedOnly(s: Section, ctx: ProjectionContext): Section | null {
  if (!s.refs) return s.type === 'TEAM' ? null : s;
  const refs = s.refs.filter((r) => !(s.type === 'TEAM' || ctx.practitionerRefs?.has(r)) || !!ctx.approvedPractitioners?.has(r));
  if (refs.length === s.refs.length) return s;
  return refs.length ? { ...s, refs } : s.type === 'TEAM' || s.type === 'SERVICES' || s.type === 'BRANCHES' ? null : { ...s, refs };
}

/** Allowlisted projection of a model for public rendering. Applies owner HIDE decisions, hidden or disabled products, unentitled modules and media without current consent. */
export function projectPublic(m: SiteModel, meta: { siteId: string; revisionNumber: number; publicationVersion: number }, ctx: ProjectionContext): PublicProjection {
  const products = m.products.filter((p) => p.enabled && p.visibility === 'PUBLIC').map((p) => ({ product: p.product, routePrefix: p.routePrefix, moduleRefs: p.moduleRefs.filter((r) => ctx.entitledModules.has(r)) }))
    // a product with no live module of its own has nothing to open: it is not listed (its route answers not-found)
    .filter((p) => p.moduleRefs.some((r) => MODULE_REGISTRY[r]?.product !== 'PLATFORM'));
  const live = new Set(products.flatMap((p) => p.moduleRefs));
  const okMedia = (x: MediaRef) => ctx.consentedMedia.has(x.mediaId);
  const pages = m.pages.map((p, i) => ({ p, i })).filter(({ p, i }) => p.visible && !hiddenPath(m, `$.pages[${i}]`)).map(({ p, i }) => ({
    pageId: p.pageId, slug: p.slug, titleI18n: p.titleI18n,
    sections: p.sections.map((s, j) => ({ s, j })).filter(({ s, j }) => !hiddenPath(m, `$.pages[${i}].sections[${j}]`) && (!s.moduleRef || MODULE_REGISTRY[s.moduleRef]?.product === 'PLATFORM' || live.has(s.moduleRef)))
      .flatMap(({ s }) => { const a = approvedOnly(s, ctx); return a ? [a.media ? { ...a, media: a.media.filter(okMedia) } : { ...a }] : []; }),
  }));
  const contact = { phone: hiddenPath(m, '$.contact.phone') ? null : m.contact.phone, whatsapp: hiddenPath(m, '$.contact.whatsapp') ? null : m.contact.whatsapp, email: hiddenPath(m, '$.contact.email') ? null : m.contact.email, mapUrl: hiddenPath(m, '$.contact.mapUrl') ? null : m.contact.mapUrl };
  return {
    schemaVersion: 1, siteId: meta.siteId, revisionNumber: meta.revisionNumber, publicationVersion: meta.publicationVersion, defaultLocale: m.defaultLocale, locales: m.locales,
    theme: { ...m.theme, logoMedia: m.theme.logoMedia && okMedia(m.theme.logoMedia) ? m.theme.logoMedia : null }, products, pages, contact, seo: m.seo,
    controls: Object.fromEntries(Object.entries(m.controls ?? {}).filter(([k]) => products.some((p) => p.product === k))) as SiteControls,
    portalHandoff: { route: PATIENT_HANDOFF_ROUTE, enabled: live.has('platform.portal_handoff') },
  };
}

// ───────────── presets (quick launch) ─────────────
export interface PresetSeed { organizationId: string; facilityId?: string | null; branchId?: string | null; locales?: Locale[]; defaultLocale?: Locale; displayNameI18n: I18nText; phone?: string | null }
const PRESET_MODULES: Record<ProductKey, string[]> = { CLINIC: ['clinic.booking', 'clinic.practitioners'], PHARMACY: ['pharmacy.storefront', 'pharmacy.prescription_request'], LAB: ['lab.booking'], DENTAL: ['dental.request'], RADIOLOGY: ['radiology.request'], NURSING: ['nursing.visit_request'] };
/** fr and es are machine-written and NOT reviewed by a native speaker. */
const PRESET_CTA: Record<Locale, string> = { en: 'Get started', ar: 'ابدأ الآن', fr: 'Commencer', es: 'Empezar' };
/** Step 1 of the quick launch: a valid, minimal, publishable-shape model from verified profile data. Content refs stay empty until the owner picks eligible offerings. */
export function presetModel(product: ProductKey, seed: PresetSeed): SiteModel {
  const locales = seed.locales ?? ['ar', 'en'];
  const mod = PRESET_MODULES[product][0];
  return {
    schemaVersion: SITE_MODEL_SCHEMA,
    identity: { organizationId: seed.organizationId, facilityId: seed.facilityId ?? null, branchId: seed.branchId ?? null },
    defaultLocale: seed.defaultLocale ?? locales[0], locales,
    products: [{ product, enabled: true, visibility: 'PUBLIC', routePrefix: PRODUCT_ROUTE_PREFIX[product], moduleRefs: [mod, 'platform.portal_handoff'] }],
    theme: { templateId: `tpl-${product.toLowerCase()}-v1`, palette: { primary: '#1D4ED8', accent: '#0F766E', surface: '#FFFFFF', text: '#0F172A' }, fontPairId: 'fp-system-v1', logoMedia: null, radius: 'MD' },
    pages: [{ pageId: 'pg-home', slug: '', titleI18n: seed.displayNameI18n, visible: true, sections: [
      { sectionId: 'sc-hero', type: 'HERO', titleI18n: seed.displayNameI18n },
      { sectionId: 'sc-cta', type: 'CTA', moduleRef: mod, ctaLabelI18n: Object.fromEntries(locales.map((l) => [l, PRESET_CTA[l]])) },
    ] }],
    contact: { phone: seed.phone ?? null, whatsapp: null, email: null, mapUrl: null },
    seo: { titleI18n: seed.displayNameI18n, descriptionI18n: {}, indexing: 'ALLOW' },
    fieldVisibility: {},
  };
}
