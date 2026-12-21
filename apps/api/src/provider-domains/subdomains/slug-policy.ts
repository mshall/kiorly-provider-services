import { RESERVED_SLUGS, validateSlug, type SlugRejection } from '../host-core';

/**
 * V7 section 12: ONE place that decides whether a subdomain name may be offered to a provider. Pure, no I/O.
 * Layers, in order: syntax (V5-A `validateSlug`), reserved-name registry (categories, extensible), then confusable and impersonation checks on a folded "skeleton".
 * Verdicts: OK; INVALID (syntax); RESERVED (exact reserved or platform name); IMPERSONATION (skeleton equals or embeds a protected name: refused outright);
 * REVIEW (looks close to a protected name or to authority wording: allowed only after a platform decision, state REVIEW_REQUIRED).
 */
export type ReservedCategory = 'PLATFORM' | 'PRODUCT' | 'SECURITY' | 'AUTHORITY' | 'INFRASTRUCTURE' | 'FINANCIAL' | 'GENERIC';

/** Extra categories on top of V5-A's flat list. Add names here or via `PROVIDER_SITE_EXTRA_RESERVED_SLUGS` (comma list `name` or `category:name`); no code change needed per environment. */
const CATEGORY_SEED: Record<ReservedCategory, readonly string[]> = {
  PLATFORM: ['kiorly', 'passport', 'marketplace', 'business', 'account', 'accounts'],
  PRODUCT: ['clinic', 'clinics', 'pharmacy', 'lab', 'labs', 'radiology', 'dental', 'nurse', 'nursing', 'physio', 'patient', 'patients', 'doctor', 'doctors', 'provider', 'providers'],
  SECURITY: ['login', 'logout', 'signin', 'signup', 'sso', 'auth', 'verify', 'secure', 'security', 'password', 'reset', 'otp', 'mfa', 'oauth', 'token'],
  AUTHORITY: ['gov', 'government', 'ministry', 'moh', 'health', 'emergency', 'official', 'police', 'court', 'hospital-authority', 'who', 'redcrescent', 'insurance', 'tax', 'customs'],
  INFRASTRUCTURE: ['www', 'api', 'app', 'apps', 'admin', 'ops', 'mail', 'smtp', 'imap', 'pop', 'mx', 'ns', 'ns1', 'ns2', 'dns', 'cdn', 'static', 'assets', 'media', 'img', 'images', 'status', 'ingress', 'edge', 'origin', 'tls', 'acme', 'cert', 'certs', 'autodiscover', 'autoconfig', 'ftp', 'git', 'webhook', 'webhooks'],
  FINANCIAL: ['pay', 'payment', 'payments', 'billing', 'invoice', 'invoices', 'bank', 'wallet', 'refund', 'refunds', 'checkout'],
  GENERIC: [],
};
/** Protected tokens a name may not impersonate (checked on the skeleton). Authority and brand words only, to keep false positives low. */
const PROTECTED_CATEGORIES: readonly ReservedCategory[] = ['PLATFORM', 'SECURITY', 'AUTHORITY', 'FINANCIAL'];

export class ReservedNameRegistry {
  private readonly byName = new Map<string, ReservedCategory>();
  constructor(extra: readonly string[] = []) {
    for (const s of RESERVED_SLUGS) this.byName.set(s, 'GENERIC');
    for (const [cat, names] of Object.entries(CATEGORY_SEED) as Array<[ReservedCategory, readonly string[]]>) for (const n of names) this.byName.set(n, cat);
    for (const e of extra) this.add(e);
  }
  /** `name` or `category:name`. Idempotent. Never removes. */
  add(entry: string): void {
    const [a, b] = entry.includes(':') ? entry.split(':', 2) : ['GENERIC', entry];
    const cat = (a.toUpperCase() as ReservedCategory);
    const name = b.trim().toLowerCase();
    if (name && /^[a-z0-9-]+$/.test(name)) this.byName.set(name, cat in CATEGORY_SEED ? cat : 'GENERIC');
  }
  has(name: string): boolean { return this.byName.has(name); }
  category(name: string): ReservedCategory | null { return this.byName.get(name) ?? null; }
  names(): string[] { return [...this.byName.keys()].sort(); }
  protectedTokens(): Array<{ token: string; category: ReservedCategory }> {
    return [...this.byName].filter(([n, c]) => PROTECTED_CATEGORIES.includes(c) && n.length >= 3).map(([token, category]) => ({ token, category }));
  }
  static fromEnv(env: NodeJS.ProcessEnv = process.env): ReservedNameRegistry {
    return new ReservedNameRegistry((env.PROVIDER_SITE_EXTRA_RESERVED_SLUGS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  }
}

/** Fold look-alike characters to one skeleton: digits to letters, `rn`->`m`, `vv`->`w`, `cl`->`d`, hyphens removed, runs collapsed. Deterministic. */
export function skeleton(slug: string): string {
  let s = slug.toLowerCase().replace(/-/g, '');
  s = s.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd');
  s = s.replace(/[01!|]/g, (c) => ({ '0': 'o', '1': 'l', '!': 'l', '|': 'l' } as Record<string, string>)[c]).replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't').replace(/8/g, 'b').replace(/9/g, 'g');
  s = s.replace(/l/g, 'i').replace(/(.)\1+/g, '$1');
  return s;
}
const skel = skeleton;

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) { // one adjacent swap (passprot / passport) counts as one edit
    let d = 0; let first = -1;
    for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) { if (first < 0) first = k; d++; }
    if (d === 2 && a[first] === b[first + 1] && a[first + 1] === b[first]) return true;
  }
  let i = 0; let j = 0; let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export type SlugVerdict =
  | { verdict: 'OK'; slug: string }
  | { verdict: 'INVALID'; reason: SlugRejection }
  | { verdict: 'RESERVED'; category: ReservedCategory }
  | { verdict: 'IMPERSONATION'; target: string; category: ReservedCategory }
  | { verdict: 'REVIEW'; target: string; category: ReservedCategory; basis: 'EMBEDS_PROTECTED' | 'NEAR_PROTECTED' };

export function checkSlug(input: unknown, reg: ReservedNameRegistry): SlugVerdict {
  const raw = typeof input === 'string' ? input.trim().toLowerCase() : input;
  // Reserved names are reported as RESERVED (with category) rather than the flat V5-A rejection, so callers can explain without disclosing the list.
  if (typeof raw === 'string' && reg.has(raw)) return { verdict: 'RESERVED', category: reg.category(raw)! };
  const v = validateSlug(raw);
  if (!v.ok) return v.reason === 'PLATFORM_NAME' ? { verdict: 'IMPERSONATION', target: 'kiorly', category: 'PLATFORM' } : v.reason === 'RESERVED' ? { verdict: 'RESERVED', category: 'GENERIC' } : { verdict: 'INVALID', reason: v.reason };
  const slug = v.slug;
  const k = skel(slug);
  const segments = slug.split('-').map(skel);
  for (const { token, category } of reg.protectedTokens()) {
    const t = skel(token);
    if (k === t) return { verdict: 'IMPERSONATION', target: token, category };                                          // e.g. k1orly, pa55port
    if (category === 'PLATFORM' && t.length >= 5 && k.includes(t)) return { verdict: 'IMPERSONATION', target: token, category }; // e.g. my-kiorly-clinic, kiorly-login
  }
  for (const { token, category } of reg.protectedTokens()) {
    const t = skel(token);
    if (segments.includes(t) || (t.length >= 5 && k.includes(t))) return { verdict: 'REVIEW', target: token, category, basis: 'EMBEDS_PROTECTED' };       // e.g. dr-moh-clinic, secure-pay-lab
    if (t.length >= 6 && editDistanceAtMostOne(k, t)) return { verdict: 'REVIEW', target: token, category, basis: 'NEAR_PROTECTED' }; // e.g. passprot, kiorli
  }
  // A skeleton equal to an ordinary reserved name (e.g. adm1n, supp0rt) is reserved too.
  for (const n of reg.names()) if (n.length >= 3 && skel(n) === k && n !== slug) return { verdict: 'RESERVED', category: reg.category(n)! };
  return { verdict: 'OK', slug };
}
