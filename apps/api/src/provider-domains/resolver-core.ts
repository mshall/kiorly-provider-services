import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { normalizeIngressHost } from './host-core';
import { SERVING_STATES, type BindingRecord, type SiteRecord } from './registry-core';

/**
 * V5-A trusted ingress contract and verified host resolver. Pure.
 *
 * INGRESS CONTRACT (v1). Only the platform ingress (CDN or load balancer layer) may tell the renderer which host a visitor asked for. It sends:
 *   x-kiorly-edge-host  the original Host the visitor used (any case, optional port, optional trailing dot)
 *   x-kiorly-edge-id    ingress identity (opaque, for audit)
 *   x-kiorly-edge-ts    unix seconds when signed
 *   x-kiorly-edge-sig   base64url HMAC-SHA256(secret, `v1|<host as sent>|<edge-id>|<ts>`)
 * The renderer ignores Host, X-Forwarded-Host and Forwarded entirely. A request without a valid signature never resolves to a tenant.
 */
export const INGRESS_HEADERS = { host: 'x-kiorly-edge-host', id: 'x-kiorly-edge-id', ts: 'x-kiorly-edge-ts', sig: 'x-kiorly-edge-sig' } as const;
export const INGRESS_MAX_SKEW_S = 120;
export const INGRESS_CONTRACT_VERSION = 'v1';

export function signIngress(secret: Buffer | string, hostAsSent: string, edgeId: string, tsSeconds: number): string {
  return createHmac('sha256', secret).update(`v1|${hostAsSent}|${edgeId}|${tsSeconds}`).digest('base64url');
}
export type IngressRejection = 'MISSING_HEADERS' | 'BAD_SIGNATURE' | 'STALE_OR_FUTURE' | 'BAD_HOST';
type H = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string | null => (typeof v === 'string' ? v : Array.isArray(v) && v.length === 1 ? v[0] : null);
/** Verify against a list of secrets (current first, then previous) so rotation never drops traffic. */
export function verifyIngress(headers: H, secrets: ReadonlyArray<Buffer | string>, now: Date): { ok: true; host: string; edgeId: string } | { ok: false; reason: IngressRejection } {
  const hostRaw = one(headers[INGRESS_HEADERS.host]); const id = one(headers[INGRESS_HEADERS.id]); const ts = one(headers[INGRESS_HEADERS.ts]); const sig = one(headers[INGRESS_HEADERS.sig]);
  if (!hostRaw || !id || !ts || !sig || secrets.length === 0) return { ok: false, reason: 'MISSING_HEADERS' };
  const t = Number(ts);
  if (!Number.isInteger(t) || Math.abs(now.getTime() / 1000 - t) > INGRESS_MAX_SKEW_S) return { ok: false, reason: 'STALE_OR_FUTURE' };
  const got = Buffer.from(sig);
  let good = false;
  for (const s of secrets) { const want = Buffer.from(signIngress(s, hostRaw, id, t)); if (want.length === got.length && timingSafeEqual(want, got)) good = true; }
  if (!good) return { ok: false, reason: 'BAD_SIGNATURE' };
  const host = normalizeIngressHost(hostRaw);
  return host ? { ok: true, host, edgeId: id } : { ok: false, reason: 'BAD_HOST' };
}

// ───────────── decision ─────────────
export type NotServedReason =
  | 'UNTRUSTED_INGRESS' | 'UNKNOWN_HOST' | 'RESERVED_HOST' | 'BINDING_NOT_ACTIVE' | 'SITE_UNPUBLISHED' | 'SITE_SUSPENDED' | 'ENTITLEMENT_LAPSED' | 'AMBIGUOUS_HOST';
export type Resolution =
  | {
      kind: 'SERVE'; host: string; canonicalHost: string; isCanonical: boolean;
      /** Aliases redirect (HTTP 302) to the canonical host unless the site opts to serve them. The path is kept; sensitive query parameters are dropped by `safeRedirectQuery`. */
      action: 'RENDER' | 'REDIRECT_TEMPORARY';
      siteId: string; organizationId: string; market: string; branchId: string | null; publicationVersion: number; bindingId: string; degraded: boolean;
      /** Search engines may index only the canonical host of a published site; test and degraded hosts are noindex. */
      indexable: boolean;
    }
  | { kind: 'NOT_SERVED'; reason: NotServedReason; host: string | null; httpStatus: 404 | 421 | 503 };

export interface ResolveOptions {
  /** Hosts that must never resolve to a provider (platform and service endpoints). */
  reservedHosts: ReadonlySet<string>;
  /** `true` outside production for TEST sites: never indexable. */
  noindexEnvironment: boolean;
  /** Alias handling. Default REDIRECT: one canonical host per site. */
  aliasMode?: 'REDIRECT' | 'SERVE';
}
export interface HostLookup { bindings: readonly BindingRecord[]; site: SiteRecord | null; primaryHost: string | null }

/**
 * Exact verified active host plus site scope. Unknown, pending, suspended, draft, lapsed or ambiguous hosts NEVER serve another tenant or a default clinic:
 * the answer is NOT_SERVED. If the lookup returns more than one holding binding for a host, that is a registry fault and it is refused, not guessed.
 */
export function resolveHost(host: string | null, lookup: HostLookup | null, opts: ResolveOptions): Resolution {
  if (!host) return { kind: 'NOT_SERVED', reason: 'UNTRUSTED_INGRESS', host: null, httpStatus: 421 };
  if (opts.reservedHosts.has(host)) return { kind: 'NOT_SERVED', reason: 'RESERVED_HOST', host, httpStatus: 404 };
  if (!lookup || lookup.bindings.length === 0 || !lookup.site) return { kind: 'NOT_SERVED', reason: 'UNKNOWN_HOST', host, httpStatus: 404 };
  const live = lookup.bindings.filter((b) => b.host === host && b.state !== 'DETACHED');
  if (live.length === 0) return { kind: 'NOT_SERVED', reason: 'UNKNOWN_HOST', host, httpStatus: 404 };
  if (live.length > 1 || new Set(live.map((b) => b.siteId)).size > 1) return { kind: 'NOT_SERVED', reason: 'AMBIGUOUS_HOST', host, httpStatus: 503 };
  const b = live[0]; const site = lookup.site;
  if (b.siteId !== site.siteId) return { kind: 'NOT_SERVED', reason: 'AMBIGUOUS_HOST', host, httpStatus: 503 };
  if (!SERVING_STATES.includes(b.state)) return { kind: 'NOT_SERVED', reason: 'BINDING_NOT_ACTIVE', host, httpStatus: 404 };
  if (site.publication === 'SUSPENDED') return { kind: 'NOT_SERVED', reason: 'SITE_SUSPENDED', host, httpStatus: 404 };
  if (site.publication !== 'PUBLISHED') return { kind: 'NOT_SERVED', reason: 'SITE_UNPUBLISHED', host, httpStatus: 404 };
  if (b.origin === 'CUSTOM' && (site.entitlement.state === 'LAPSED' || site.entitlement.customDomain === 'NONE')) return { kind: 'NOT_SERVED', reason: 'ENTITLEMENT_LAPSED', host, httpStatus: 404 };
  const canonicalHost = lookup.primaryHost ?? b.host;
  const isCanonical = canonicalHost === b.host;
  const degraded = b.state === 'DEGRADED';
  return {
    kind: 'SERVE', host, canonicalHost, isCanonical,
    action: isCanonical || opts.aliasMode === 'SERVE' ? 'RENDER' : 'REDIRECT_TEMPORARY',
    siteId: site.siteId, organizationId: site.organizationId, market: site.market, branchId: site.branchId, publicationVersion: site.publicationVersion, bindingId: b.bindingId,
    degraded, indexable: isCanonical && !degraded && !opts.noindexEnvironment,
  };
}

// ───────────── caches ─────────────
const part = (v: string): string => { if (v.includes('\n') || v.includes('\u0000')) throw new Error('cache key part invalid'); return encodeURIComponent(v); };
/** Every cache (CDN, SSR, app, media) keys on all five. Two tenants can never share an entry because the host AND the tenant AND the version are all in the key. */
export function cacheKey(r: Pick<Extract<Resolution, { kind: 'SERVE' }>, 'host' | 'siteId' | 'publicationVersion'>, path: string, locale: string): string {
  return ['ph1', part(r.host), part(r.siteId), String(r.publicationVersion), part(locale.toLowerCase()), createHash('sha256').update(path).digest('hex').slice(0, 24)].join(':');
}
/** Tags to purge on publish, withdrawal, suspension, reassignment and rollback: one per alias plus the site, so every alias is invalidated together. */
export function purgeTags(siteId: string, bindings: readonly Pick<BindingRecord, 'host' | 'state'>[]): string[] {
  const hosts = bindings.map((b) => `host:${b.host}`);
  return [...new Set([`site:${siteId}`, ...hosts])].sort();
}
/** Query parameters that must never be forwarded through a public redirect (claim, payment, session or medical tokens, and anything credential-like). */
const SENSITIVE_PARAM = /^(token|access_token|id_token|refresh_token|code|state|session|sid|sess|jwt|auth|key|apikey|api_key|secret|password|otp|claim|claim_token|pay|payment|payment_token|intent|checkout|cs|receipt|rx|result|report|mrn|nid|ssn|phone|email|dob)$/i;
const SENSITIVE_HINT = /(token|secret|session|passw|claim|payment|otp)/i;
export function safeRedirectQuery(query: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) {
    if (SENSITIVE_PARAM.test(k) || SENSITIVE_HINT.test(k)) continue;
    const val = Array.isArray(v) ? v[0] : v;
    if (typeof val === 'string' && val.length <= 200) out[k] = val;
  }
  return out;
}
