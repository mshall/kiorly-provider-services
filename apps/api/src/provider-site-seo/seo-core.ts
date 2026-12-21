import { LOCALES, type Locale, isLocale } from '@kiorly/platform/common/locale-core';
import { buildUrlset } from '@kiorly/platform/common/sitemap-xml';
import { safeRedirectQuery, type Resolution } from '../provider-domains/provider-domains-public';

/**
 * V5-B: SEO and rendering rules of provider direct sites (V5 section 08). Pure, no I/O, no host literals.
 *
 * One canonical hostname per site (the registry's primary). Every page lives at `https://<canonicalHost>/<locale><path>`; the market is fixed by the host,
 * so there is no country segment (the Marketplace profile keeps its own `/{locale}/{cc}/...` convention and its own canonical, see `marketplaceIndependent`).
 * Canonical, hreflang, sitemap, structured data and Open Graph all use the registry's canonical host, never the request host, so an alias can never leak
 * into a signal. TEST is always noindex. Aliases, renamed slugs and legacy portal links answer with ONE temporary redirect (never a chain, never a loop).
 */

export type SeoEnvironment = { noindexEnvironment: boolean; servedLocales: readonly Locale[]; indexableLocales: readonly Locale[]; defaultLocale: Locale };
export const DEFAULT_SEO_ENV: SeoEnvironment = { noindexEnvironment: true, servedLocales: ['ar', 'en'], indexableLocales: ['ar', 'en'], defaultLocale: 'ar' };

export type SiteServe = Extract<Resolution, { kind: 'SERVE' }>;

// ───────────── paths ─────────────
export const MAX_PATH_LENGTH = 512;
/** Direct-site paths that are transactional or personal. Never indexed, never in a sitemap, never redirected to a customer domain with their query. */
export const DIRECT_SITE_PRIVATE_PREFIXES = [
  '/api', '/auth', '/account', '/checkout', '/pay', '/book/confirm', '/book/payment', '/handoff', '/preview', '/draft', '/signin', '/signup', '/claim', '/portal', '/records', '/results', '/rx', '/visit-status', '/invite', '/activate', '/wallet', '/passport', '/q', '/r', '/f',
] as const;
const segmentOf = (p: string): string => p.split('/')[1] ?? '';
export function isDirectSitePrivatePath(path: string): boolean {
  const p = path.toLowerCase();
  return DIRECT_SITE_PRIVATE_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`));
}

export type PathVerdict = { ok: true; path: string; changed: boolean } | { ok: false; reason: 'EMPTY' | 'TOO_LONG' | 'NOT_ABSOLUTE' | 'CONTROL_CHARS' | 'BACKSLASH' | 'DOT_SEGMENT' | 'ENCODED_SEPARATOR' | 'BAD_ENCODING' | 'SCHEME_OR_AUTHORITY' };
/**
 * Normal form of a request path: lower case, one slash between segments, no trailing slash (root stays `/`). Anything that could be turned into an open
 * redirect or a path traversal is refused instead of repaired. `changed` is true when the input was not already in normal form.
 */
export function normalizeSitePath(raw: string): PathVerdict {
  if (typeof raw !== 'string' || raw === '') return { ok: false, reason: 'EMPTY' };
  if (raw.length > MAX_PATH_LENGTH) return { ok: false, reason: 'TOO_LONG' };
  if (!raw.startsWith('/')) return { ok: false, reason: 'NOT_ABSOLUTE' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: 'CONTROL_CHARS' };
  if (raw.includes('\\')) return { ok: false, reason: 'BACKSLASH' };
  if (/%(2f|5c)/i.test(raw)) return { ok: false, reason: 'ENCODED_SEPARATOR' };
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { return { ok: false, reason: 'BAD_ENCODING' }; }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(decoded)) return { ok: false, reason: 'CONTROL_CHARS' };
  const segs = raw.split('/').slice(1);
  if (segs.some((s) => s === '.' || s === '..' || /^%2e/i.test(s) || /^\.\.?$/.test(safeDecode(s)))) return { ok: false, reason: 'DOT_SEGMENT' };
  if (raw.startsWith('//') || /^\/[a-z][a-z0-9+.-]*:/i.test(raw)) return { ok: false, reason: 'SCHEME_OR_AUTHORITY' };
  const kept = segs.filter((s) => s !== '');
  const norm = kept.length === 0 ? '/' : `/${kept.map((s) => s.toLowerCase()).join('/')}`;
  return { ok: true, path: norm, changed: norm !== raw };
}
const safeDecode = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };

/** `/ar/services` -> { locale: 'ar', rest: '/services' }; `/services` -> null. The first segment decides the language, as everywhere in the public namespace. */
export function splitLocale(path: string): { locale: Locale; rest: string } | null {
  const first = segmentOf(path);
  if (!isLocale(first)) return null;
  const rest = path.slice(first.length + 1);
  return { locale: first, rest: rest === '' ? '' : rest };
}
const queryString = (q: Record<string, string>): string => {
  const keys = Object.keys(q).sort();
  return keys.length ? `?${keys.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(q[k]!)}`).join('&')}` : '';
};

// ───────────── projection (what the renderer gives us; allowlisted public fields only) ─────────────
export const VERTICALS = ['DOCTOR', 'CLINIC', 'DENTAL', 'PHARMACY', 'LAB', 'RADIOLOGY', 'NURSING'] as const;
export type Vertical = (typeof VERTICALS)[number];
export interface OpeningHours { days: ReadonlyArray<'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday'>; opens: string; closes: string }
export interface PublicProfile {
  vertical: Vertical; name: string; description?: string; logoUrl?: string; imageUrl?: string; telephone?: string;
  address?: { street?: string; city?: string; region?: string; country?: string; postalCode?: string };
  geo?: { lat: number; lng: number }; openingHours?: readonly OpeningHours[]; sameAs?: readonly string[]; priceRange?: string; languages?: readonly Locale[];
}
export interface ProjectionPage {
  /** Path without the locale, `''` for the home page, `/services`, `/team`. Never private. */
  path: string; locales: readonly Locale[]; lastmod?: string | null;
  /** The page asked to stay out of search (thin, duplicate, in review). */
  noindex?: boolean; title?: Partial<Record<Locale, string>>; description?: Partial<Record<Locale, string>>;
}
export interface SiteProjection {
  siteId: string; publicationVersion: number; defaultLocale: Locale; pages: readonly ProjectionPage[];
  profiles: Partial<Record<Locale, PublicProfile>>;
}

// ───────────── indexability ─────────────
export type NoindexReason = 'NOT_CANONICAL_HOST' | 'NON_PRODUCTION' | 'DEGRADED_HOST' | 'PRIVATE_PATH' | 'LOCALE_NOT_INDEXABLE' | 'PAGE_NOINDEX' | 'NOT_PUBLISHED' | 'RESOLVER_NOINDEX';
export interface Indexability { indexable: boolean; reasons: NoindexReason[] }

export function pageIndexability(r: SiteServe, env: SeoEnvironment, locale: Locale, page: Pick<ProjectionPage, 'path' | 'noindex'> | null): Indexability {
  const reasons: NoindexReason[] = [];
  if (!r.isCanonical) reasons.push('NOT_CANONICAL_HOST');
  if (env.noindexEnvironment) reasons.push('NON_PRODUCTION');
  if (r.degraded) reasons.push('DEGRADED_HOST');
  if (!r.indexable && !reasons.includes('NOT_CANONICAL_HOST') && !env.noindexEnvironment && !r.degraded) reasons.push('RESOLVER_NOINDEX');
  if (!env.indexableLocales.includes(locale)) reasons.push('LOCALE_NOT_INDEXABLE');
  if (!page) reasons.push('NOT_PUBLISHED');
  else {
    if (isDirectSitePrivatePath(page.path) || page.path.split('/').some((s) => s.startsWith('_'))) reasons.push('PRIVATE_PATH');
    if (page.noindex) reasons.push('PAGE_NOINDEX');
  }
  return { indexable: reasons.length === 0, reasons };
}

// ───────────── head model ─────────────
export interface Alt { hreflang: string; href: string }
const absolute = (host: string, locale: Locale, path: string): string => `https://${host}/${locale}${path === '/' ? '' : path}`;
export const canonicalUrl = (canonicalHost: string, locale: Locale, pagePath: string): string => absolute(canonicalHost, locale, pagePath);

/**
 * hreflang set: only languages that are BOTH indexable in this deployment AND have real content for this page (a locale without a page never gets an alternate:
 * no dead alternates). The page's own language is always listed (self reference) even when it is noindex. x-default points at the site's default language.
 * Always on the canonical host.
 */
export function alternatesFor(canonicalHost: string, page: Pick<ProjectionPage, 'path' | 'locales'>, self: Locale, env: SeoEnvironment, siteDefault: Locale): Alt[] {
  const offered = new Set<Locale>(page.locales.filter((l) => env.indexableLocales.includes(l) && env.servedLocales.includes(l)));
  offered.add(self);
  const alts: Alt[] = LOCALES.filter((l) => offered.has(l)).map((l) => ({ hreflang: l, href: absolute(canonicalHost, l, page.path || '/') }));
  const def = offered.has(siteDefault) ? siteDefault : (alts[0]?.hreflang as Locale);
  alts.push({ hreflang: 'x-default', href: absolute(canonicalHost, def, page.path || '/') });
  return alts;
}

export interface PageSeo {
  canonical: string; alternates: Alt[]; indexable: boolean; noindexReasons: NoindexReason[];
  robotsMeta: string; xRobotsTag: string | null; locale: Locale; dir: 'ltr' | 'rtl'; title: string; description: string;
  og: { type: 'website'; url: string; title: string; description: string; image: string | null; locale: string; localeAlternates: string[]; siteName: string };
  jsonLd: unknown[];
}
const OG_LOCALE: Record<Locale, string> = { ar: 'ar_EG', en: 'en_US', fr: 'fr_FR', es: 'es_ES' };
export const robotsMetaFor = (indexable: boolean): string => (indexable ? 'index,follow,max-image-preview:large,max-snippet:-1' : 'noindex,nofollow');

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

export function buildPageSeo(r: SiteServe, env: SeoEnvironment, projection: SiteProjection, locale: Locale, pagePath: string): PageSeo | null {
  const page = projection.pages.find((p) => p.path === (pagePath === '/' ? '' : pagePath) || p.path === pagePath);
  if (!page || !page.locales.includes(locale) || !env.servedLocales.includes(locale)) return null;
  const idx = pageIndexability(r, env, locale, page);
  const profile = projection.profiles[locale];
  const name = profile?.name ?? '';
  const title = clip(page.title?.[locale] ?? name, 70);
  const description = clip(page.description?.[locale] ?? profile?.description ?? '', 200);
  const canonical = canonicalUrl(r.canonicalHost, locale, page.path || '/');
  const alternates = alternatesFor(r.canonicalHost, page, locale, env, projection.defaultLocale);
  const altLocales = alternates.map((a) => a.hreflang).filter((h): h is Locale => h !== 'x-default' && h !== locale && isLocale(h)).map((h) => OG_LOCALE[h]);
  return {
    canonical, alternates, indexable: idx.indexable, noindexReasons: idx.reasons, robotsMeta: robotsMetaFor(idx.indexable), xRobotsTag: idx.indexable ? null : 'noindex, nofollow',
    locale, dir: locale === 'ar' ? 'rtl' : 'ltr', title, description,
    og: { type: 'website', url: canonical, title, description, image: safeHttpsUrl(profile?.imageUrl ?? profile?.logoUrl) , locale: OG_LOCALE[locale], localeAlternates: altLocales, siteName: name },
    jsonLd: profile ? buildStructuredData(profile, canonical, locale, page.path || '/', r.canonicalHost) : [],
  };
}

// ───────────── structured data ─────────────
const SCHEMA_TYPE: Record<Vertical, string> = { DOCTOR: 'Physician', CLINIC: 'MedicalClinic', DENTAL: 'Dentist', PHARMACY: 'Pharmacy', LAB: 'DiagnosticLab', RADIOLOGY: 'MedicalClinic', NURSING: 'MedicalBusiness' };
export const safeHttpsUrl = (v: string | undefined | null): string | null => {
  if (!v) return null;
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null; } catch { return null; }
};
const phone = (v: string | undefined): string | null => (v && /^\+?[0-9 ()-]{6,20}$/.test(v) ? v : null);
const drop = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0))) as T;

/**
 * schema.org JSON-LD from an ALLOWLISTED projection only: name, description, logo/image (https), telephone, address, geo, opening hours, sameAs (https), price range.
 * No ratings, no review markup, no patient, staff-personal or clinical field can enter because the input type has none. The site's own host is the `url`.
 */
export function buildStructuredData(p: PublicProfile, pageUrl: string, locale: Locale, pagePath: string, canonicalHost: string): unknown[] {
  const origin = `https://${canonicalHost}`;
  const entity = drop({
    '@context': 'https://schema.org', '@type': SCHEMA_TYPE[p.vertical], '@id': `${origin}/#organization`, name: p.name, description: p.description, url: `${origin}/${locale}`, inLanguage: locale,
    logo: safeHttpsUrl(p.logoUrl), image: safeHttpsUrl(p.imageUrl ?? p.logoUrl), telephone: phone(p.telephone), priceRange: p.priceRange && p.priceRange.length <= 20 ? p.priceRange : null,
    address: p.address ? drop({ '@type': 'PostalAddress', streetAddress: p.address.street, addressLocality: p.address.city, addressRegion: p.address.region, postalCode: p.address.postalCode, addressCountry: p.address.country }) : null,
    geo: p.geo && Number.isFinite(p.geo.lat) && Number.isFinite(p.geo.lng) && Math.abs(p.geo.lat) <= 90 && Math.abs(p.geo.lng) <= 180 ? { '@type': 'GeoCoordinates', latitude: p.geo.lat, longitude: p.geo.lng } : null,
    openingHoursSpecification: (p.openingHours ?? []).filter((h) => /^\d{2}:\d{2}$/.test(h.opens) && /^\d{2}:\d{2}$/.test(h.closes)).map((h) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: h.days, opens: h.opens, closes: h.closes })),
    sameAs: (p.sameAs ?? []).map(safeHttpsUrl).filter((x): x is string => !!x),
  });
  const out: unknown[] = [entity];
  if (pagePath === '/') {
    out.push({ '@context': 'https://schema.org', '@type': 'WebSite', '@id': `${origin}/#website`, url: `${origin}/${locale}`, name: p.name, inLanguage: locale, publisher: { '@id': `${origin}/#organization` } });
  } else {
    out.push({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: p.name, item: `${origin}/${locale}` }, { '@type': 'ListItem', position: 2, name: pagePath.split('/').filter(Boolean).pop() ?? '', item: pageUrl }] });
  }
  return out;
}

// ───────────── robots and sitemap ─────────────
/** robots.txt of a provider host. Only the canonical host of a published site in production allows crawling; everything else is a total block. */
export function buildRobotsTxt(r: SiteServe | null, env: SeoEnvironment): string {
  const allow = !!r && r.isCanonical && r.indexable && !env.noindexEnvironment && !r.degraded;
  if (!allow || !r) return ['# Not for indexing (alias, test, degraded or unpublished host).', 'User-agent: *', 'Disallow: /', ''].join('\n');
  const lines = ['User-agent: *'];
  for (const l of env.indexableLocales) lines.push(`Allow: /${l}/`);
  for (const p of DIRECT_SITE_PRIVATE_PREFIXES) lines.push(`Disallow: ${p}/`, `Disallow: ${p}$`);
  lines.push('', `Sitemap: https://${r.canonicalHost}/sitemap.xml`, '');
  return lines.join('\n');
}

/**
 * sitemap.xml of ONE site on its canonical host. Alias hosts have none (null: the edge answers 404, so no second sitemap competes). TEST and degraded hosts get a valid
 * EMPTY urlset. Pages: published, not noindex, not private, only in indexable locales that really have the page, each with its hreflang set.
 */
export function buildSiteSitemap(r: SiteServe, env: SeoEnvironment, projection: SiteProjection): string | null {
  if (!r.isCanonical) return null;
  if (env.noindexEnvironment || r.degraded || !r.indexable) return buildUrlset([]);
  const urls: Array<{ loc: string; lastmod: Date | null; alternates: Alt[] }> = [];
  for (const page of [...projection.pages].sort((a, b) => a.path.localeCompare(b.path))) {
    for (const l of page.locales) {
      if (!env.indexableLocales.includes(l) || !env.servedLocales.includes(l)) continue;
      const idx = pageIndexability(r, env, l, page);
      if (!idx.indexable) continue;
      const lm = page.lastmod ? new Date(page.lastmod) : null;
      urls.push({ loc: canonicalUrl(r.canonicalHost, l, page.path || '/'), lastmod: lm && !Number.isNaN(lm.getTime()) ? lm : null, alternates: alternatesFor(r.canonicalHost, page, l, env, projection.defaultLocale) });
    }
  }
  return buildUrlset(urls);
}

// ───────────── redirects ─────────────
export type RedirectPlan =
  | { kind: 'NONE' }
  | { kind: 'NOT_FOUND'; reason: string }
  | { kind: 'REDIRECT'; status: 301 | 302; location: string; reason: 'ALIAS' | 'NORMALIZE_PATH' | 'ADD_LOCALE' | 'ALIAS_AND_PATH' | 'LEGACY_PORTAL' };

/**
 * ONE hop to the final URL, whatever combination of alias host, non-normal path and missing language applies (no chains, no loops: the target is always the registry's
 * canonical host with a normal-form path in a served language, and a request already there gets NONE).
 *  - 301 only when the host stays the same and the path is merely normalised (stable, same-site, cannot expire);
 *  - 302 for every cross-host move (a customer domain can expire, so it is never cached permanently) and for choosing a default language;
 *  - the query goes through `safeRedirectQuery` (claim, payment, session and medical parameters are dropped); the destination host comes from the registry, never from input.
 */
export function planDirectRedirect(r: SiteServe, rawPath: string, rawQuery: Record<string, string | string[] | undefined>, env: SeoEnvironment, siteDefault: Locale): RedirectPlan {
  const v = normalizeSitePath(rawPath);
  if (!v.ok) return { kind: 'NOT_FOUND', reason: v.reason };
  let path = v.path; let addedLocale = false;
  const sp = splitLocale(path);
  if (sp) { if (!env.servedLocales.includes(sp.locale)) return { kind: 'NOT_FOUND', reason: 'LOCALE_NOT_SERVED' }; if (path === `/${sp.locale}/`) path = `/${sp.locale}`; }
  else if (isDirectSitePrivatePath(path)) { /* private paths are never language-prefixed and never moved */ }
  else { const def = env.servedLocales.includes(siteDefault) ? siteDefault : env.defaultLocale; path = path === '/' ? `/${def}` : `/${def}${path}`; addedLocale = true; }
  const hostMoves = !r.isCanonical || r.action === 'REDIRECT_TEMPORARY';
  const pathMoves = path !== rawPath;
  if (!hostMoves && !pathMoves) return { kind: 'NONE' };
  if (hostMoves && isDirectSitePrivatePath(path)) {
    // transactional paths are never carried to another host: the alias answers "not here"; the visitor uses the canonical host link
    return { kind: 'NOT_FOUND', reason: 'PRIVATE_PATH_ON_ALIAS' };
  }
  const q = isDirectSitePrivatePath(path) ? '' : queryString(safeRedirectQuery(rawQuery));
  const location = `https://${r.canonicalHost}${path}${q}`;
  const status: 301 | 302 = hostMoves || addedLocale ? 302 : 301;
  const reason = hostMoves ? (pathMoves ? 'ALIAS_AND_PATH' : 'ALIAS') : addedLocale ? 'ADD_LOCALE' : 'NORMALIZE_PATH';
  return { kind: 'REDIRECT', status, location, reason };
}

/** Legacy portal paths of the product apps: `/p/:slug` (Passport page), `/b/:slug` (clinic booking page), `/s/:slug` (lab storefront). Token paths are never listed. */
const LEGACY = /^\/(p|b|s)\/([a-z0-9][a-z0-9-]{1,38}[a-z0-9])(\/.*)?$/;
const NEVER_MOVE = /^\/(q|r|pay|f|rx|claim|checkout|invite|activate)\//;
/** Public sub-pages a legacy link may carry over to the direct site. Anything else lands on the home page. */
export const LEGACY_CARRY_OVER = ['services', 'team', 'locations', 'contact', 'insurance', 'hours', 'prices'] as const;

export interface LegacyTarget { canonicalHost: string; defaultLocale: Locale; published: boolean; legacyMode: 'OFF' | 'REDIRECT' }
export function parseLegacyPath(rawPath: string): { kind: 'p' | 'b' | 's'; slug: string; rest: string } | null {
  const v = normalizeSitePath(rawPath);
  if (!v.ok || NEVER_MOVE.test(`${v.path}/`)) return null;
  const sp = splitLocale(v.path);
  const base = sp ? v.path.slice(sp.locale.length + 1) : v.path;
  const m = LEGACY.exec(base);
  return m ? { kind: m[1] as 'p' | 'b' | 's', slug: m[2]!, rest: m[3] ?? '' } : null;
}
/**
 * Where a legacy link goes once its slug maps (by stable site id) to a published, served direct site. Always temporary (the rollout is reversible), never forwards
 * tokens, keeps a leading language and one allowlisted public sub-page, and answers NONE (the product app keeps serving the page) when the mode is OFF or the site is
 * not published.
 */
export function planLegacyRedirect(rawPath: string, rawQuery: Record<string, string | string[] | undefined>, t: LegacyTarget | null, env: SeoEnvironment): RedirectPlan {
  const legacy = parseLegacyPath(rawPath);
  if (!legacy || !t || t.legacyMode === 'OFF' || !t.published) return { kind: 'NONE' };
  const v = normalizeSitePath(rawPath); if (!v.ok) return { kind: 'NONE' };
  const sp = splitLocale(v.path);
  const lang = sp && env.servedLocales.includes(sp.locale) ? sp.locale : env.servedLocales.includes(t.defaultLocale) ? t.defaultLocale : env.defaultLocale;
  const sub = legacy.rest.split('/').filter(Boolean)[0] ?? '';
  const tail = (LEGACY_CARRY_OVER as readonly string[]).includes(sub) ? `/${sub}` : '';
  return { kind: 'REDIRECT', status: 302, location: `https://${t.canonicalHost}/${lang}${tail}${queryString(safeRedirectQuery(rawQuery))}`, reason: 'LEGACY_PORTAL' };
}

/** The direct site and the Marketplace profile of one provider are independent documents: each is its own canonical, neither lists the other as an alternate, and they never share a host. */
export function marketplaceIndependent(directCanonical: string, marketplaceCanonical: string, directAlternates: readonly Alt[]): boolean {
  try {
    const d = new URL(directCanonical); const m = new URL(marketplaceCanonical);
    return d.host !== m.host && directCanonical !== marketplaceCanonical && !directAlternates.some((a) => new URL(a.href).host === m.host);
  } catch { return false; }
}
