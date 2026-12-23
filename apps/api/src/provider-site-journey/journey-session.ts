import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Server-issued guest session: `v1.<random>.<expiry>.<mac>`, bound to one site. Stateless; only the random part ever reaches an adapter. Pure. */
export const GUEST_SESSION_TTL_S = 7 * 86_400;
const mac = (secret: Buffer | string, siteId: string, rand: string, exp: number) => createHmac('sha256', secret).update(`v1|${siteId}|${rand}|${exp}`).digest('base64url');

export function issueGuestSession(secret: Buffer | string, siteId: string, now: Date): { guestSession: string; expiresAt: string } {
  const rand = randomBytes(32).toString('base64url');
  const exp = Math.floor(now.getTime() / 1000) + GUEST_SESSION_TTL_S;
  return { guestSession: `v1.${rand}.${exp}.${mac(secret, siteId, rand, exp)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

/** The subject id of a valid session for THIS site, or null (malformed, forged, expired or another site's: no difference). */
export function readGuestSession(secret: Buffer | string, siteId: string, token: unknown, now: Date): string | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const m = /^v1\.([A-Za-z0-9_-]{43})\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return null;
  const exp = Number(m[2]);
  if (exp * 1000 <= now.getTime()) return null;
  const want = Buffer.from(mac(secret, siteId, m[1]!, exp)); const got = Buffer.from(m[3]!);
  return want.length === got.length && timingSafeEqual(want, got) ? m[1]! : null;
}
