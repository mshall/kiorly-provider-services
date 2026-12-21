import { domainToASCII, domainToUnicode } from 'node:url';

/**
 * V5-A host and slug normalisation. Pure, no I/O, no host literals (zones always arrive as parameters).
 * One canonical spelling per hostname: lower case, no trailing dot, punycode (A-label) form. Every registry lookup, uniqueness check and cache key
 * uses the value returned here and nothing else.
 */
export type HostKind = 'INCLUDED' | 'APEX' | 'WWW' | 'SUBDOMAIN';
export type HostRejection =
  | 'EMPTY' | 'TOO_LONG' | 'HAS_SCHEME_PATH_OR_PORT' | 'WILDCARD' | 'IP_LITERAL' | 'SINGLE_LABEL' | 'BAD_LABEL' | 'NUMERIC_TLD'
  | 'MIXED_SCRIPT' | 'IDN_INVALID' | 'PUBLIC_SUFFIX_ONLY' | 'PLATFORM_ZONE' | 'RESERVED_TLD' | 'RESERVED_NAME';
export type HostResult = { ok: true; host: string; unicode: string; labels: string[]; kind: HostKind; registrable: string } | { ok: false; reason: HostRejection };

/** Multi-label public suffixes the platform knows about. A heuristic, NOT the full Public Suffix List: an unknown suffix is treated as one label. */
export const KNOWN_MULTI_LABEL_SUFFIXES: readonly string[] = [
  'com.eg', 'org.eg', 'net.eg', 'edu.eg', 'gov.eg', 'sci.eg', 'med.eg', 'com.sa', 'org.sa', 'med.sa', 'net.sa', 'com.ae', 'org.ae', 'net.ae', 'co.ae',
  'co.uk', 'org.uk', 'com.au', 'co.za', 'com.tr', 'com.br', 'co.in',
];
const RESERVED_TLDS = new Set(['localhost', 'local', 'internal', 'invalid', 'lan', 'home', 'corp', 'onion', 'arpa']);
/** Fixture-only TLDs (RFC 2606): accepted only when the caller passes `allowFixtureTlds` (local and test environments). */
const FIXTURE_TLDS = new Set(['test', 'example']);
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Han', 'Hangul', 'Hiragana', 'Katakana', 'Devanagari', 'Armenian'] as const;
const scriptRes = SCRIPTS.map((s) => [s, new RegExp(`\\p{Script=${s}}`, 'u')] as const);
/** Scripts used by a label. A label mixing Latin with any other script (a classic homograph) is refused. Arabic digits/Latin digits are script-neutral. */
export function scriptsOf(label: string): string[] {
  const out = new Set<string>();
  for (const ch of label) for (const [s, re] of scriptRes) if (re.test(ch)) out.add(s);
  return [...out];
}

export function publicSuffixOf(labels: readonly string[]): string {
  const two = labels.slice(-2).join('.');
  return KNOWN_MULTI_LABEL_SUFFIXES.includes(two) ? two : labels[labels.length - 1];
}

export interface HostPolicy {
  /** Platform-owned zones (for example the production zone and the test zone). A custom host may never be inside or equal to one. */
  platformZones: readonly string[];
  /** Accept `.test` / `.example` (owned fixtures). Never true in pilot or production. */
  allowFixtureTlds?: boolean;
}

/** Normalise and validate a hostname a provider wants to connect (custom domain). */
export function normalizeCustomHost(input: unknown, policy: HostPolicy): HostResult {
  if (typeof input !== 'string') return { ok: false, reason: 'EMPTY' };
  let s = input.trim().normalize('NFKC');
  if (!s) return { ok: false, reason: 'EMPTY' };
  if (/[/?#@\s:\\]/.test(s)) return { ok: false, reason: 'HAS_SCHEME_PATH_OR_PORT' };
  s = s.replace(/\.+$/, '');
  if (!s) return { ok: false, reason: 'EMPTY' };
  if (s.includes('*')) return { ok: false, reason: 'WILDCARD' };
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s) || /^[0-9a-f:]+$/i.test(s) && s.includes(':')) return { ok: false, reason: 'IP_LITERAL' };
  const lowered = s.toLowerCase();
  // Script check on the user-visible form before conversion (a homograph is visible only there).
  const visible = lowered.split('.').map((l) => (l.startsWith('xn--') ? domainToUnicode(l) : l));
  for (const l of visible) if (scriptsOf(l).length > 1) return { ok: false, reason: 'MIXED_SCRIPT' };
  if (/\.\d+$/.test(lowered)) return { ok: false, reason: 'NUMERIC_TLD' };
  const ascii = domainToASCII(lowered);
  if (!ascii) return { ok: false, reason: 'IDN_INVALID' };
  if (ascii.length > 253) return { ok: false, reason: 'TOO_LONG' };
  const labels = ascii.split('.');
  if (labels.length < 2) return { ok: false, reason: 'SINGLE_LABEL' };
  for (const l of labels) if (!LABEL_RE.test(l)) return { ok: false, reason: 'BAD_LABEL' };
  const tld = labels[labels.length - 1];
  if (/^\d+$/.test(tld)) return { ok: false, reason: 'NUMERIC_TLD' };
  if (RESERVED_TLDS.has(tld)) return { ok: false, reason: 'RESERVED_TLD' };
  if (FIXTURE_TLDS.has(tld) && !policy.allowFixtureTlds) return { ok: false, reason: 'RESERVED_TLD' };
  for (const z of policy.platformZones) { const zone = z.toLowerCase(); if (ascii === zone || ascii.endsWith(`.${zone}`)) return { ok: false, reason: 'PLATFORM_ZONE' }; }
  const suffix = publicSuffixOf(labels);
  const suffixLen = suffix.split('.').length;
  if (labels.length <= suffixLen) return { ok: false, reason: 'PUBLIC_SUFFIX_ONLY' };
  const registrable = labels.slice(-(suffixLen + 1)).join('.');
  const kind: HostKind = ascii === registrable ? 'APEX' : ascii === `www.${registrable}` ? 'WWW' : 'SUBDOMAIN';
  return { ok: true, host: ascii, unicode: labels.map((l) => domainToUnicode(l)).join('.'), labels, kind, registrable };
}

/** Normalise a host that arrives from ingress (must already be a valid DNS name; no policy decisions about ownership here). */
export function normalizeIngressHost(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase();
  if (!s || s.length > 260) return null;
  const m = /^(.*?)(?::(\d{1,5}))?$/.exec(s);
  s = (m?.[1] ?? '').replace(/\.+$/, '');
  if (!s || /[/?#@\s*\\]/.test(s)) return null;
  const ascii = domainToASCII(s);
  if (!ascii || ascii.length > 253) return null;
  const labels = ascii.split('.');
  if (!labels.every((l) => LABEL_RE.test(l))) return null;
  return ascii;
}

// ───────────── included Kiorly subdomain: slug rules ─────────────
/** Names that never go to a provider: platform and service names, environments, products, and words that impersonate the platform or authority. */
export const RESERVED_SLUGS: readonly string[] = [
  'www', 'api', 'app', 'apps', 'admin', 'ops', 'auth', 'login', 'logout', 'signin', 'signup', 'sso', 'id', 'passport', 'account', 'accounts', 'pay', 'payments', 'payment', 'billing',
  'webhooks', 'webhook', 'book', 'booking', 'bookings', 'business', 'mail', 'smtp', 'imap', 'pop', 'mx', 'ns', 'ns1', 'ns2', 'dns', 'cdn', 'static', 'assets', 'media', 'img', 'images',
  'status', 'docs', 'doc', 'help', 'support', 'staging', 'stage', 'test', 'tests', 'dev', 'prod', 'production', 'pilot', 'preview', 'sandbox', 'demo', 'internal', 'localhost',
  'kiorly', 'marketplace', 'clinic', 'clinics', 'pharmacy', 'lab', 'labs', 'radiology', 'dental', 'nurse', 'nursing', 'physio', 'patient', 'patients', 'doctor', 'doctors',
  'provider', 'providers', 'eg', 'sa', 'ae', 'ksa', 'uae', 'egypt', 'm', 'mobile', 'web', 'site', 'sites', 'p', 'link', 'links', 'qr', 'r', 'rx', 'verify', 'secure', 'security',
  'official', 'gov', 'government', 'ministry', 'moh', 'health', 'emergency', 'autodiscover', 'autoconfig', 'ftp', 'git', 'blog', 'news', 'shop', 'store', 'about', 'contact', 'legal', 'privacy', 'terms',
  'root', 'system', 'null', 'undefined', 'wildcard', 'ingress', 'edge', 'origin', 'sites-origin', 'tls', 'acme', 'cert', 'certs',
];
const RESERVED = new Set(RESERVED_SLUGS);
export type SlugRejection = 'EMPTY' | 'TOO_SHORT' | 'TOO_LONG' | 'BAD_CHARS' | 'HYPHEN_EDGE' | 'DOUBLE_HYPHEN' | 'ALL_DIGITS' | 'RESERVED' | 'PLATFORM_NAME';
export const SLUG_MIN = 3;
export const SLUG_MAX = 40;

/** Included-subdomain slug: ASCII only by design (no homograph surface on the platform's own zone). Returns the canonical slug or a rejection. */
export function validateSlug(input: unknown): { ok: true; slug: string } | { ok: false; reason: SlugRejection } {
  if (typeof input !== 'string') return { ok: false, reason: 'EMPTY' };
  const slug = input.trim().toLowerCase();
  if (!slug) return { ok: false, reason: 'EMPTY' };
  if (slug.length < SLUG_MIN) return { ok: false, reason: 'TOO_SHORT' };
  if (slug.length > SLUG_MAX) return { ok: false, reason: 'TOO_LONG' };
  if (!/^[a-z0-9-]+$/.test(slug)) return { ok: false, reason: 'BAD_CHARS' };
  if (slug.startsWith('-') || slug.endsWith('-')) return { ok: false, reason: 'HYPHEN_EDGE' };
  if (slug.includes('--')) return { ok: false, reason: 'DOUBLE_HYPHEN' };
  if (/^\d+$/.test(slug)) return { ok: false, reason: 'ALL_DIGITS' };
  if (RESERVED.has(slug)) return { ok: false, reason: 'RESERVED' };
  if (slug.includes('kiorly')) return { ok: false, reason: 'PLATFORM_NAME' };
  return { ok: true, slug };
}

/** Deterministic alternates for a taken slug: same inputs, same output, no randomness. Only valid, untaken, unreserved candidates are returned. */
export function alternateSlugs(slug: string, taken: ReadonlySet<string>, market: string, count = 3): string[] {
  const m = market.toLowerCase().replace(/[^a-z]/g, '').slice(0, 3);
  const candidates: string[] = [];
  if (m) candidates.push(`${slug}-${m}`);
  for (let i = 2; candidates.length < count + 8; i++) candidates.push(`${slug}-${i}`);
  const out: string[] = [];
  for (const c of candidates) {
    const base = c.slice(0, SLUG_MAX);
    if (taken.has(base) || out.includes(base)) continue;
    if (!validateSlug(base).ok) continue;
    out.push(base);
    if (out.length === count) break;
  }
  return out;
}

/** Build the included host `<slug>.<zone>` (zone is one of the platform zones, passed by the caller). */
export function includedHostOf(slug: string, zone: string): string { return `${slug}.${zone.toLowerCase().replace(/^\.+|\.+$/g, '')}`; }

/** If `host` is a single label directly under one of the zones, return `{slug, zone}`. Deeper names (`a.b.zone`) and the zone itself are not included hosts. */
export function parseIncludedHost(host: string, zones: readonly string[]): { slug: string; zone: string } | null {
  for (const z of zones) {
    const zone = z.toLowerCase();
    if (!host.endsWith(`.${zone}`)) continue;
    const label = host.slice(0, -(zone.length + 1));
    if (label && !label.includes('.')) return { slug: label, zone };
  }
  return null;
}
