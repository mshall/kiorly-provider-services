/**
 * V5-F: origin, cookie, widget and callback policy for provider sites. PURE.
 * Private surfaces (sign-in, Passport, health files, payment, authenticated patient operations) live only on controlled Kiorly origins.
 */
import { normalizeIngressHost } from '../provider-domains/provider-domains-public';

/** Session cookies are host-only: `__Host-` prefix, Secure, HttpOnly, Path=/, no Domain attribute. Never a parent-domain cookie. */
export const SESSION_COOKIE_ATTRS = 'Secure; HttpOnly; SameSite=Lax; Path=/' as const;
export const sessionCookie = (name: string, value: string, maxAgeS: number): string => `__Host-${name.replace(/^__Host-/, '')}=${value}; ${SESSION_COOKIE_ATTRS}; Max-Age=${Math.trunc(maxAgeS)}`;
export interface CookieVerdict { ok: boolean; problems: string[] }
export function checkSetCookie(header: string): CookieVerdict {
  const problems: string[] = [];
  const parts = header.split(';').map((s) => s.trim());
  const attrs = parts.slice(1).map((s) => s.toLowerCase());
  if (attrs.some((a) => a.startsWith('domain='))) problems.push('DOMAIN_ATTRIBUTE');
  if (!attrs.includes('secure')) problems.push('NOT_SECURE');
  if (!attrs.includes('httponly')) problems.push('NOT_HTTPONLY');
  if (!attrs.includes('path=/')) problems.push('PATH_NOT_ROOT');
  if (!parts[0].startsWith('__Host-')) problems.push('NO_HOST_PREFIX');
  if (attrs.some((a) => a === 'samesite=none')) problems.push('SAMESITE_NONE');
  return { ok: problems.length === 0, problems };
}

export type PageClass = 'PUBLIC_SITE' | 'PRIVATE';
export interface SecurityPolicy { csp: string; thirdPartyTags: false; tenantScripts: false; referrerPolicy: 'no-referrer' | 'strict-origin-when-cross-origin'; framePolicy: 'DENY' | 'APPROVED_ONLY' }
/**
 * No tenant-supplied script, ever. Third-party tags never on PRIVATE pages (and the public site ships none by default).
 * Private pages cannot be framed. Public pages may only be framed by origins approved for that site (widgets).
 */
export function securityPolicy(c: PageClass, approvedFrameAncestors: readonly string[]): SecurityPolicy {
  const frame = c === 'PRIVATE' ? "'none'" : approvedFrameAncestors.length ? approvedFrameAncestors.join(' ') : "'none'";
  const csp = ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", `frame-ancestors ${frame}`, "img-src 'self' data:", "connect-src 'self'"].join('; ');
  return { csp, thirdPartyTags: false, tenantScripts: false, referrerPolicy: c === 'PRIVATE' ? 'no-referrer' : 'strict-origin-when-cross-origin', framePolicy: c === 'PRIVATE' || approvedFrameAncestors.length === 0 ? 'DENY' : 'APPROVED_ONLY' };
}

/** Exact https origin match. The site's OWN verified active hosts and configured platform origins qualify; nothing else (no wildcard, no suffix, no scheme downgrade, no port tricks). */
export function isApprovedWidgetOrigin(origin: unknown, siteActiveHosts: readonly string[], platformOrigins: readonly string[]): boolean {
  if (typeof origin !== 'string') return false;
  let u: URL;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.pathname !== '/' || u.search || u.hash) return false;
  const host = normalizeIngressHost(u.hostname);
  if (!host) return false;
  if (platformOrigins.includes(`https://${host}`)) return true;
  return siteActiveHosts.map((h) => normalizeIngressHost(h)).includes(host);
}

/**
 * OAuth redirect and payment-webhook registries hold ONLY controlled Kiorly callbacks. A customer-owned hostname is never eligible,
 * and an included provider subdomain is not a callback either: sign-in and payment return through the controlled origin and then hand back (handoff-core).
 */
export function isEligibleCallback(url: unknown, callbackAllowlist: readonly string[], customerHosts: readonly string[]): boolean {
  if (typeof url !== 'string') return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash) return false;
  const host = normalizeIngressHost(u.hostname);
  if (!host || customerHosts.map((h) => normalizeIngressHost(h)).includes(host)) return false;
  return callbackAllowlist.includes(`${u.origin}${u.pathname}`);
}

/** True when the URL carries something that must never sit in a URL (token, claim, payment, medical identifier...). */
export function urlHasSensitiveParams(url: string): boolean {
  let u: URL;
  try { u = new URL(url, 'https://x.invalid'); } catch { return true; }
  const keys: string[] = []; u.searchParams.forEach((_v, k) => keys.push(k));
  return keys.length > 0 && keys.some((k) => /^(token|access_token|id_token|code|state|session|sid|jwt|auth|key|secret|password|otp|claim|claim_token|payment|payment_token|intent|mrn|nid|ssn|phone|email|dob)$/i.test(k) || /(token|secret|session|passw|claim|payment|otp)/i.test(k));
}
