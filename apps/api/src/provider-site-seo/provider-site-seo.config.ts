import { CanActivate, Injectable } from '@nestjs/common';
import { forbidden } from '@kiorly/platform/common/errors';
import { parseLocaleList, DEFAULT_LOCALE } from '@kiorly/platform/common/locale-core';
import type { SeoServiceConfig } from './provider-site-seo.service';

/** Environment switch (code default OFF). Separate from PROVIDER_DOMAINS_ENABLED: the registry can be on while the public SEO surface is still dark. */
export const PROVIDER_SITE_SEO_VAR = 'PROVIDER_SITE_SEO_ENABLED';
export const providerSiteSeoOn = (): boolean => process.env[PROVIDER_SITE_SEO_VAR] === 'true';
@Injectable()
export class ProviderSiteSeoGuard implements CanActivate {
  canActivate(): boolean {
    if (!providerSiteSeoOn()) throw forbidden('FEATURE_DISABLED', 'Provider site SEO is not enabled in this environment', { key: PROVIDER_SITE_SEO_VAR });
    return true;
  }
}

/**
 *  SITE_ENVIRONMENT                      only `production` is ever indexable (shared with the public site)
 *  SITE_SERVED_LOCALES / SITE_INDEXABLE_LOCALES  same switches as the public site (fr and es stay noindex until signed off)
 *  PROVIDER_SITE_LEGACY_REDIRECTS        OFF (default) or REDIRECT: legacy /p /b /s links answer a temporary redirect to the direct site
 *  PROVIDER_SITE_EDGE_CACHE_SECONDS      shared-cache lifetime of rendered pages, robots and sitemap (default 300)
 */
export function loadSeoServiceConfig(env: NodeJS.ProcessEnv = process.env): SeoServiceConfig {
  const served = parseLocaleList(env.SITE_SERVED_LOCALES);
  const indexable = parseLocaleList(env.SITE_INDEXABLE_LOCALES, served).filter((l) => served.includes(l));
  const n = Number(env.PROVIDER_SITE_EDGE_CACHE_SECONDS);
  return {
    env: { noindexEnvironment: env.SITE_ENVIRONMENT !== 'production', servedLocales: served, indexableLocales: indexable, defaultLocale: DEFAULT_LOCALE },
    legacyMode: env.PROVIDER_SITE_LEGACY_REDIRECTS === 'REDIRECT' ? 'REDIRECT' : 'OFF',
    edgeCacheSeconds: Number.isFinite(n) && n >= 0 && n <= 3600 && env.PROVIDER_SITE_EDGE_CACHE_SECONDS ? n : 300,
  };
}
