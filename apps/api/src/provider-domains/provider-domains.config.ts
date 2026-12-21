import { createHmac } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { RESERVED_SLUGS } from './host-core';
import type { Env } from './registry-core';
import type { ProviderDomainsConfig } from './provider-domains.service';
import { forbidden } from '@kiorly/platform/common/errors';
import { CanActivate, Injectable } from '@nestjs/common';

/** Environment switch (code default OFF, same pattern as the Passport groups). Not a registry flag: it never bypasses a launch-locked gate. */
export const PROVIDER_DOMAINS_VAR = 'PROVIDER_DOMAINS_ENABLED';
export const providerDomainsOn = (): boolean => process.env[PROVIDER_DOMAINS_VAR] === 'true';
@Injectable()
export class ProviderDomainsGuard implements CanActivate {
  canActivate(): boolean {
    if (!providerDomainsOn()) throw forbidden('FEATURE_DISABLED', 'Provider domains are not enabled in this environment', { key: PROVIDER_DOMAINS_VAR });
    return true;
  }
}
const list = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
export const providerDomainsEnv = (): Env => {
  const e = (process.env.SITE_ENVIRONMENT ?? 'local').toLowerCase();
  return e === 'test' || e === 'pilot' || e === 'prod' ? e : e === 'production' ? 'prod' : 'local';
};

/**
 * All hosts come from the environment (registry-emitted), never from code literals. With no zones configured the feature has nothing it may serve and
 * every included-subdomain operation fails closed.
 *  PROVIDER_SITE_ZONES              comma list of platform zones (included-subdomain zones and their parents that custom hosts may never use)
 *  PROVIDER_SITE_INCLUDED_ZONE      the zone of this environment where `<slug>.<zone>` is issued
 *  PROVIDER_SITE_ROUTING_TARGET     stable hostname a customer CNAME points to (empty = custom connect refuses)
 *  PROVIDER_SITE_ROUTING_ADDRESSES  optional stable addresses for apex without ALIAS
 *  PROVIDER_SITE_CAA_ISSUERS        CAA issuer domains our ingress certificate authority uses
 *  PROVIDER_SITE_WILDCARD_CERT_REF  opaque reference of the wildcard certificate of the included zone
 *  PROVIDER_SITE_RESERVED_HOSTS     extra exact hosts that never resolve to a provider (service endpoints)
 *  PROVIDER_SITE_INGRESS_SECRETS    comma list, current first (secret-store injected; rotation keeps the previous one)
 */
export function loadProviderDomainsConfig(env: NodeJS.ProcessEnv = process.env): ProviderDomainsConfig {
  const zones = list(env.PROVIDER_SITE_ZONES);
  const includedZone = (env.PROVIDER_SITE_INCLUDED_ZONE ?? zones[0] ?? '').trim().toLowerCase();
  const reserved = new Set<string>([...zones, ...list(env.PROVIDER_SITE_RESERVED_HOSTS)]);
  for (const z of zones) for (const s of RESERVED_SLUGS) reserved.add(`${s}.${z}`);
  return {
    env: providerDomainsEnv(), platformZones: zones, includedZone, routingTarget: (env.PROVIDER_SITE_ROUTING_TARGET ?? '').trim().toLowerCase() || null,
    routingAddresses: list(env.PROVIDER_SITE_ROUTING_ADDRESSES), platformAaaa: list(env.PROVIDER_SITE_ROUTING_AAAA), caaIssuers: list(env.PROVIDER_SITE_CAA_ISSUERS),
    challengeSecret: createHmac('sha256', Buffer.from(cfg().fieldKey, 'base64')).update('provider-domains:challenge:v1').digest(),
    ingressSecrets: (env.PROVIDER_SITE_INGRESS_SECRETS ?? '').split(',').map((s) => s.trim()).filter(Boolean), reservedHosts: reserved,
    slugRedirectDays: Math.min(90, Math.max(1, Number(env.PROVIDER_SITE_SLUG_REDIRECT_DAYS) || 30)),
    wildcardCertRef: (env.PROVIDER_SITE_WILDCARD_CERT_REF ?? '').trim() || null,
  };
}
