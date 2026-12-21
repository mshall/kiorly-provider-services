/**
 * CORS of the public plans endpoint only (`/api/v1/public/plans`), read-only. The Kiorly site reads it from its own origin. Allowed origins: `PLANS_PUBLIC_ORIGINS` when set,
 * otherwise `LEADS_PUBLIC_ORIGINS` (the same site origin, generated from the URL registry), plus the platform's own allow-list. Route-scoped on purpose: the site origin is NOT
 * added to the API-wide CORS list. GET only, no credentials, a disallowed origin simply gets no CORS headers.
 */
// Do not import leads-public / leads-cors here: that creates a circular load
// (site-plans ↔ leads) that leaves SitePlansService undefined at Nest DI time.
// Mirror LEADS_PUBLIC_ORIGINS + platform allow-list the same way leads-cors does.
import { allowedCorsOrigins } from '@kiorly/platform/common/security';

type Env = Record<string, string | undefined>;
const splitOrigins = (raw: string | undefined): string[] =>
  (raw ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
export const plansPublicOrigins = (env: Env = process.env): string[] =>
  [...new Set([...splitOrigins(env.LEADS_PUBLIC_ORIGINS), ...allowedCorsOrigins(env), ...splitOrigins(env.PLANS_PUBLIC_ORIGINS)])];

interface Req { method?: string; headers: Record<string, string | string[] | undefined> }
interface Res { setHeader(k: string, v: string): void; status(n: number): Res; end(): void }

export function plansPublicCors(env: Env = process.env) {
  return (req: Req, res: Res, next: () => void): void => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : undefined;
    if (origin && plansPublicOrigins(env).includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'content-type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    next();
  };
}

/** The Kiorly site also reads the public flag list (to know whether the applicant portal is open). A plain GET needs no preflight, so everything else about that route stays as it was. */
export function siteFlagsCors(env: Env = process.env) {
  return (req: Req, res: Res, next: () => void): void => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : undefined;
    if (req.method === 'GET' && origin && plansPublicOrigins(env).includes(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
    next();
  };
}
