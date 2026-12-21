import { cacheKey, type Resolution, type ProviderDomainsService, type RegistryRepo, type SiteRecord } from '../provider-domains/provider-domains-public';
import type { Locale } from '@kiorly/platform/common/locale-core';
import {
  buildPageSeo, buildRobotsTxt, buildSiteSitemap, isDirectSitePrivatePath, normalizeSitePath, planDirectRedirect, planLegacyRedirect, splitLocale,
  type PageSeo, type RedirectPlan, type SeoEnvironment, type SiteProjection, type SiteServe,
} from './seo-core';

/** What the shared renderer (V6-B) gives the SEO layer: the published, allowlisted projection of one site. No clinical data, never a default tenant. */
export interface SiteProjectionPort { get(site: SiteRecord): Promise<SiteProjection | null> }
export type Query = Record<string, string | string[] | undefined>;
export type Headers = Record<string, string | string[] | undefined>;
export type OutHeaders = Record<string, string>;

export type PageDecision =
  | { kind: 'NOT_SERVED'; status: 404 | 421 | 503; reason: string; headers: OutHeaders }
  | { kind: 'NOT_FOUND'; status: 404; reason: string; headers: OutHeaders }
  | { kind: 'REDIRECT'; status: 301 | 302; location: string; reason: string; headers: OutHeaders }
  | { kind: 'PRIVATE'; status: 200; headers: OutHeaders }
  | { kind: 'RENDER'; status: 200; seo: PageSeo; siteId: string; organizationId: string; market: string; branchId: string | null; publicationVersion: number; cacheKey: string; headers: OutHeaders };

export interface SeoServiceConfig { env: SeoEnvironment; legacyMode: 'OFF' | 'REDIRECT'; edgeCacheSeconds: number }

const NO_STORE: OutHeaders = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };
const tagsFor = (siteId: string, host: string): string => `site:${siteId},host:${host}`;

/**
 * V5-B decision service. Every public answer starts from the registry's verified resolution (signed ingress only) and ends in one of: not served (generic, never another
 * tenant), one redirect, a private pass-through (noindex) or a render decision carrying the full SEO model, cache key and purge tags.
 */
export class ProviderSiteSeoService {
  constructor(private readonly domains: ProviderDomainsService, private readonly repo: RegistryRepo, private readonly projections: SiteProjectionPort, private readonly cfg: SeoServiceConfig) {}

  private async serve(headers: Headers): Promise<{ r: SiteServe } | { out: Extract<PageDecision, { kind: 'NOT_SERVED' }> }> {
    const res: Resolution = await this.domains.resolve(headers);
    if (res.kind === 'NOT_SERVED') return { out: { kind: 'NOT_SERVED', status: res.httpStatus, reason: res.reason, headers: { ...NO_STORE } } };
    return { r: res };
  }

  async page(headers: Headers, rawPath: string, rawQuery: Query = {}): Promise<PageDecision> {
    const s = await this.serve(headers); if ('out' in s) return s.out;
    const r = s.r; const env = this.cfg.env;
    const site = await this.repo.getSite(r.siteId);
    const projection = site ? await this.projections.get(site) : null;
    const siteDefault: Locale = projection?.defaultLocale ?? env.defaultLocale;
    const plan = planDirectRedirect(r, rawPath, rawQuery, env, siteDefault);
    if (plan.kind === 'NOT_FOUND') return { kind: 'NOT_FOUND', status: 404, reason: plan.reason, headers: { ...NO_STORE } };
    if (plan.kind === 'REDIRECT') return this.asRedirect(plan);
    const v = normalizeSitePath(rawPath);
    if (!v.ok) return { kind: 'NOT_FOUND', status: 404, reason: v.reason, headers: { ...NO_STORE } };
    if (isDirectSitePrivatePath(v.path)) return { kind: 'PRIVATE', status: 200, headers: { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' } };
    const sp = splitLocale(v.path);
    if (!sp || !projection) return { kind: 'NOT_FOUND', status: 404, reason: projection ? 'NO_LOCALE' : 'NO_PROJECTION', headers: { ...NO_STORE } };
    const pagePath = sp.rest === '' ? '/' : sp.rest;
    const seo = buildPageSeo(r, env, projection, sp.locale, pagePath);
    if (!seo) return { kind: 'NOT_FOUND', status: 404, reason: 'PAGE_NOT_PUBLISHED', headers: { ...NO_STORE } };
    const key = cacheKey(r, v.path, sp.locale);
    const out: OutHeaders = {
      'cache-control': `public, max-age=0, s-maxage=${this.cfg.edgeCacheSeconds}, stale-while-revalidate=60`,
      vary: 'accept-encoding', 'cache-tag': tagsFor(r.siteId, r.host), 'x-kiorly-cache-key': key, 'content-language': sp.locale,
      ...(seo.xRobotsTag ? { 'x-robots-tag': seo.xRobotsTag } : {}),
    };
    return { kind: 'RENDER', status: 200, seo, siteId: r.siteId, organizationId: r.organizationId, market: r.market, branchId: r.branchId, publicationVersion: r.publicationVersion, cacheKey: key, headers: out };
  }

  private asRedirect(plan: Extract<RedirectPlan, { kind: 'REDIRECT' }>): PageDecision {
    return {
      kind: 'REDIRECT', status: plan.status, location: plan.location, reason: plan.reason,
      // a cross-host or language redirect is never cached by anything shared; only same-host path normalisation may be
      headers: { location: plan.location, 'cache-control': plan.status === 301 ? 'public, max-age=300' : 'no-store', 'x-robots-tag': 'noindex, nofollow' },
    };
  }

  async robots(headers: Headers): Promise<{ status: number; body: string; headers: OutHeaders }> {
    const s = await this.serve(headers);
    if ('out' in s) return { status: s.out.status, body: buildRobotsTxt(null, this.cfg.env), headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } };
    return { status: 200, body: buildRobotsTxt(s.r, this.cfg.env), headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=0, s-maxage=${this.cfg.edgeCacheSeconds}`, 'cache-tag': tagsFor(s.r.siteId, s.r.host) } };
  }

  async sitemap(headers: Headers): Promise<{ status: number; body: string; headers: OutHeaders }> {
    const s = await this.serve(headers);
    const notFound = (status: number) => ({ status, body: '', headers: { ...NO_STORE } });
    if ('out' in s) return notFound(s.out.status);
    const site = await this.repo.getSite(s.r.siteId); const projection = site ? await this.projections.get(site) : null;
    if (!projection) return notFound(404);
    const xml = buildSiteSitemap(s.r, this.cfg.env, projection);
    if (xml === null) return notFound(404); // an alias never publishes a sitemap: the canonical host has the only one
    return { status: 200, body: xml, headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': `public, max-age=0, s-maxage=${this.cfg.edgeCacheSeconds}`, 'cache-tag': tagsFor(s.r.siteId, s.r.host), ...(this.cfg.env.noindexEnvironment ? { 'x-robots-tag': 'noindex' } : {}) } };
  }

  /**
   * Legacy product-app link (`/p/:slug`, `/b/:slug`, `/s/:slug`, optionally language-prefixed). Maps by the registry's site (slug -> stable site id) to the site's
   * current primary ACTIVE host. Mode OFF, unknown slug, unpublished site and token paths all answer NONE: the product app keeps serving what it served.
   */
  async legacy(rawPath: string, rawQuery: Query = {}): Promise<RedirectPlan> {
    const v = normalizeSitePath(rawPath); if (!v.ok) return { kind: 'NONE' };
    const m = /\/(?:p|b|s)\/([a-z0-9][a-z0-9-]{1,38}[a-z0-9])(?:\/|$)/.exec(v.path); if (!m) return { kind: 'NONE' };
    const site = await this.repo.getSiteBySlug(m[1]!);
    if (!site || site.publication !== 'PUBLISHED') return { kind: 'NONE' };
    const primary = (await this.repo.listBindings(site.siteId)).find((b) => b.isPrimary && b.state === 'ACTIVE');
    if (!primary) return { kind: 'NONE' };
    const projection = await this.projections.get(site);
    return planLegacyRedirect(rawPath, rawQuery, { canonicalHost: primary.host, defaultLocale: projection?.defaultLocale ?? this.cfg.env.defaultLocale, published: true, legacyMode: this.cfg.legacyMode }, this.cfg.env);
  }
}

/** Placeholder projection until the shared renderer (V6-B) binds the real one: a home page in every served language with the slug as the name. FIXTURE only. */
export class MinimalProjectionPort implements SiteProjectionPort {
  constructor(private readonly locales: readonly Locale[], private readonly defaultLocale: Locale) {}
  async get(site: SiteRecord): Promise<SiteProjection> {
    const profiles: SiteProjection['profiles'] = {};
    for (const l of this.locales) profiles[l] = { vertical: 'CLINIC', name: site.slug };
    return { siteId: site.siteId, publicationVersion: site.publicationVersion, defaultLocale: this.defaultLocale, pages: [{ path: '', locales: this.locales }], profiles };
  }
}
