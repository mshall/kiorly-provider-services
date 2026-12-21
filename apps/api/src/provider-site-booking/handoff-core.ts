/**
 * V5-F: short-lived, single-use, opaque handoff from a public provider site to a controlled Kiorly origin (sign-in, booking commit, payment, patient portal).
 * The link carries ONLY the opaque reference. Intent, site, return path and patient binding stay on the server. PURE decision rules.
 */
import { createHash, randomBytes } from 'node:crypto';
import { safeRedirectQuery } from '../provider-domains/provider-domains-public';

export const HANDOFF_INTENTS = ['BOOK', 'SIGN_IN', 'PAY', 'PORTAL'] as const;
export type HandoffIntent = (typeof HANDOFF_INTENTS)[number];
export const HANDOFF_TTL_S = 300;
export const HANDOFF_REF_RE = /^ho_[A-Za-z0-9_-]{22}$/;
export const newHandoffRef = (): string => `ho_${randomBytes(16).toString('base64url')}`;
export const handoffHash = (ref: string): string => createHash('sha256').update(`handoff:${ref}`).digest('hex');

export interface HandoffRecord {
  refHash: string; siteId: string; intent: HandoffIntent; returnPath: string;
  /** Patient the handoff is bound to (null = any authenticated patient, e.g. sign-in). */
  boundSub: string | null;
  expiresAt: Date; redeemedAt: Date | null; revokedAt: Date | null;
}

/** Path only, on the site's own canonical host. No scheme, no host, no protocol-relative, no backslash, no traversal, no control characters. */
export function sanitizeReturnPath(p: unknown): string | null {
  if (typeof p !== 'string' || p.length === 0 || p.length > 300) return null;
  if (!p.startsWith('/') || p.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(p)) return null;
  if (/%(2e|2f|5c|0a|0d|00)/i.test(p) || /(^|\/)\.\.(\/|$)/.test(p)) return null;
  let url: URL;
  try { url = new URL(p, 'https://x.invalid'); } catch { return null; }
  if (url.origin !== 'https://x.invalid') return null;
  const q: Record<string, string> = {};
  url.searchParams.forEach((v, k) => { q[k] = v; });
  const safe = safeRedirectQuery(q);
  const keep = new URLSearchParams(safe).toString();
  return url.pathname + (keep ? `?${keep}` : '');
}

export type IssueFacts = { siteServes: boolean; canonicalHost: string | null; callerSub: string | null };
export type IssueOutcome =
  | { ok: true; ref: string; record: HandoffRecord; url: string }
  | { ok: false; code: 'SITE_NOT_SERVING' | 'RETURN_PATH_INVALID' | 'INTENT_INVALID' | 'SIGN_IN_REQUIRED' | 'ORIGIN_NOT_CONFIGURED' };

/**
 * `platformOrigin` is a controlled Kiorly origin from configuration (never a customer domain, never request-derived).
 * PAY and PORTAL are patient-bound: the caller must be signed in, and only that patient can redeem.
 */
export function issueHandoff(i: { siteId: string; intent: string; returnPath: unknown; platformOrigin: string | null; facts: IssueFacts; now: Date }): IssueOutcome {
  if (!(HANDOFF_INTENTS as readonly string[]).includes(i.intent)) return { ok: false, code: 'INTENT_INVALID' };
  const intent = i.intent as HandoffIntent;
  if (!i.platformOrigin || !/^https:\/\/[a-z0-9.-]+$/.test(i.platformOrigin)) return { ok: false, code: 'ORIGIN_NOT_CONFIGURED' };
  if (!i.facts.siteServes || !i.facts.canonicalHost) return { ok: false, code: 'SITE_NOT_SERVING' };
  const path = sanitizeReturnPath(i.returnPath);
  if (!path) return { ok: false, code: 'RETURN_PATH_INVALID' };
  const bound = intent === 'PAY' || intent === 'PORTAL';
  if (bound && !i.facts.callerSub) return { ok: false, code: 'SIGN_IN_REQUIRED' };
  const ref = newHandoffRef();
  const record: HandoffRecord = { refHash: handoffHash(ref), siteId: i.siteId, intent, returnPath: path, boundSub: bound ? i.facts.callerSub : null, expiresAt: new Date(i.now.getTime() + HANDOFF_TTL_S * 1000), redeemedAt: null, revokedAt: null };
  return { ok: true, ref, record, url: `${i.platformOrigin}/h/${ref}` };
}

export interface RedeemFacts { now: Date; callerSub: string | null; siteServes: boolean; canonicalHost: string | null; expectedIntent?: HandoffIntent }
export type RedeemOutcome =
  | { ok: true; intent: HandoffIntent; siteId: string; /** Where to send the person back, rebuilt on the CURRENT canonical host. */ returnUrl: string; revalidate: { price: true; availability: true; eligibility: true } }
  | { ok: false; code: 'NOT_FOUND' | 'EXPIRED' | 'ALREADY_REDEEMED' | 'REVOKED' | 'SIGN_IN_REQUIRED' | 'WRONG_PATIENT' | 'INTENT_MISMATCH' | 'SITE_NOT_SERVING' };

/** Every failure for a missing, malformed or other-tenant reference is NOT_FOUND. The caller consumes the record atomically on success (compare-and-set on redeemedAt). */
export function decideRedeem(ref: unknown, r: HandoffRecord | null, f: RedeemFacts): RedeemOutcome {
  if (typeof ref !== 'string' || !HANDOFF_REF_RE.test(ref) || !r || r.refHash !== handoffHash(ref)) return { ok: false, code: 'NOT_FOUND' };
  if (r.revokedAt) return { ok: false, code: 'REVOKED' };
  if (r.redeemedAt) return { ok: false, code: 'ALREADY_REDEEMED' };
  if (r.expiresAt.getTime() <= f.now.getTime()) return { ok: false, code: 'EXPIRED' };
  if (f.expectedIntent && f.expectedIntent !== r.intent) return { ok: false, code: 'INTENT_MISMATCH' };
  if (r.boundSub) {
    if (!f.callerSub) return { ok: false, code: 'SIGN_IN_REQUIRED' };
    if (f.callerSub !== r.boundSub) return { ok: false, code: 'WRONG_PATIENT' };
  }
  if (!f.siteServes || !f.canonicalHost) return { ok: false, code: 'SITE_NOT_SERVING' };
  return { ok: true, intent: r.intent, siteId: r.siteId, returnUrl: `https://${f.canonicalHost}${r.returnPath}`, revalidate: { price: true, availability: true, eligibility: true } };
}

/** Commitment never trusts what the site showed: price, availability and eligibility are re-read on the controlled origin. */
export function revalidateCommit(i: { quotedPriceMinor: number; currentPriceMinor: number; slotStillFree: boolean; eligible: boolean }): { ok: true } | { ok: false; code: 'NOT_ELIGIBLE' | 'SLOT_TAKEN' | 'PRICE_CHANGED'; currentPriceMinor?: number } {
  if (!i.eligible) return { ok: false, code: 'NOT_ELIGIBLE' };
  if (!i.slotStillFree) return { ok: false, code: 'SLOT_TAKEN' };
  if (i.quotedPriceMinor !== i.currentPriceMinor) return { ok: false, code: 'PRICE_CHANGED', currentPriceMinor: i.currentPriceMinor };
  return { ok: true };
}
