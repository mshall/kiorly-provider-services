import { RESERVED_SLUGS, alternateSlugs, includedHostOf, normalizeCustomHost, normalizeIngressHost, parseIncludedHost, validateSlug } from './host-core';

const policy = { platformZones: ['kiorly.example', 'test.kiorly.example'], allowFixtureTlds: true };
const prodPolicy = { platformZones: ['kiorly.example'], allowFixtureTlds: false };
const bad = (h: unknown, reason: string, p = policy) => { const r = normalizeCustomHost(h, p); expect(r.ok).toBe(false); if (!r.ok) expect(r.reason).toBe(reason); };

describe('custom host normalisation', () => {
  it('lower-cases, drops the trailing dot and classifies apex / www / subdomain', () => {
    const a = normalizeCustomHost('Clinic-Demo.Example.', policy); expect(a).toMatchObject({ ok: true, host: 'clinic-demo.example', kind: 'APEX', registrable: 'clinic-demo.example' });
    expect(normalizeCustomHost('WWW.clinic-demo.example', policy)).toMatchObject({ ok: true, host: 'www.clinic-demo.example', kind: 'WWW' });
    expect(normalizeCustomHost('clinic.clinic-demo.example', policy)).toMatchObject({ ok: true, kind: 'SUBDOMAIN' });
  });
  it('treats known multi-label suffixes as the suffix (com.eg)', () => {
    expect(normalizeCustomHost('clinic-demo.com.eg', policy)).toMatchObject({ ok: true, kind: 'APEX', registrable: 'clinic-demo.com.eg' });
    expect(normalizeCustomHost('www.clinic-demo.com.eg', policy)).toMatchObject({ ok: true, kind: 'WWW' });
    bad('com.eg', 'PUBLIC_SUFFIX_ONLY');
  });
  it('converts internationalised names to one punycode spelling, Unicode and A-label inputs agree', () => {
    const u = normalizeCustomHost('عيادة-أحمد.example', policy); const a = normalizeCustomHost(u.ok ? u.host : '', policy);
    expect(u.ok && a.ok && u.host === a.host).toBe(true); expect(u.ok && u.host.startsWith('xn--')).toBe(true);
    expect(normalizeCustomHost('bücher.example', policy)).toMatchObject({ ok: true, host: 'xn--bcher-kva.example' });
  });
  it('refuses mixed-script homographs (Latin + Cyrillic), including their punycode form', () => {
    bad('pаypal.example', 'MIXED_SCRIPT');
    bad('xn--pypal-4ve.example', 'MIXED_SCRIPT');
  });
  it('refuses wildcards, schemes, paths, ports, IPs, single labels and numeric TLDs', () => {
    bad('*.clinic-demo.example', 'WILDCARD');
    bad('https://clinic-demo.example', 'HAS_SCHEME_PATH_OR_PORT'); bad('clinic-demo.example/path', 'HAS_SCHEME_PATH_OR_PORT'); bad('clinic-demo.example:8443', 'HAS_SCHEME_PATH_OR_PORT');
    bad('10.1.2.3', 'IP_LITERAL'); bad('clinic', 'SINGLE_LABEL'); bad('clinic.123', 'NUMERIC_TLD'); bad('', 'EMPTY'); bad(42, 'EMPTY'); bad('-bad-.example', 'BAD_LABEL');
  });
  it('refuses platform zones and everything under them, and reserved TLDs (fixture TLDs only where allowed)', () => {
    bad('kiorly.example', 'PLATFORM_ZONE'); bad('clinic-demo.kiorly.example', 'PLATFORM_ZONE'); bad('x.test.kiorly.example', 'PLATFORM_ZONE');
    bad('printer.local', 'RESERVED_TLD'); bad('host.internal', 'RESERVED_TLD'); bad('clinic-demo.test', 'RESERVED_TLD', prodPolicy);
  });
  it('rejects overlong names', () => { bad(`${'a'.repeat(64)}.example`, 'BAD_LABEL'); bad(`${('a'.repeat(60) + '.').repeat(5)}example`, 'TOO_LONG'); });
});

describe('ingress host normalisation', () => {
  it('strips the port and trailing dot, lower-cases, refuses junk', () => {
    expect(normalizeIngressHost('Clinic-Demo.Kiorly.Example:443')).toBe('clinic-demo.kiorly.example');
    expect(normalizeIngressHost('clinic-demo.kiorly.example.')).toBe('clinic-demo.kiorly.example');
    for (const x of ['', 'a b', '*.x.example', 'x.example/y', 'a@b.example', null, 5]) expect(normalizeIngressHost(x)).toBeNull();
  });
});

describe('slug rules', () => {
  it('accepts ordinary slugs and canonicalises case', () => { expect(validateSlug(' Clinic-Demo ')).toEqual({ ok: true, slug: 'clinic-demo' }); });
  it.each([
    ['', 'EMPTY'], ['ab', 'TOO_SHORT'], ['a'.repeat(41), 'TOO_LONG'], ['dr_demo', 'BAD_CHARS'], ['دكتور', 'BAD_CHARS'], ['-demo', 'HYPHEN_EDGE'], ['demo-', 'HYPHEN_EDGE'],
    ['xn--abc', 'DOUBLE_HYPHEN'], ['dr--demo', 'DOUBLE_HYPHEN'], ['12345', 'ALL_DIGITS'], ['admin', 'RESERVED'], ['webhooks', 'RESERVED'], ['kiorly-support', 'PLATFORM_NAME'],
  ])('refuses %s', (s, why) => { const r = validateSlug(s); expect(r.ok).toBe(false); if (!r.ok) expect(r.reason).toBe(why); });
  it('reserves every platform and service name that was listed', () => { for (const s of ['api', 'app', 'auth', 'passport', 'pay', 'book', 'business', 'mail', 'status']) expect(RESERVED_SLUGS).toContain(s); });
  it('alternates are deterministic, valid, untaken', () => {
    const taken = new Set(['clinic-demo', 'clinic-demo-eg', 'clinic-demo-2']);
    const a = alternateSlugs('clinic-demo', taken, 'EG'); expect(a).toEqual(['clinic-demo-3', 'clinic-demo-4', 'clinic-demo-5']);
    expect(alternateSlugs('clinic-demo', taken, 'EG')).toEqual(a);
    expect(alternateSlugs('clinic-demo', new Set(['clinic-demo']), 'EG')[0]).toBe('clinic-demo-eg');
  });
  it('builds and parses single-label included hosts only', () => {
    expect(includedHostOf('clinic-demo', 'test.kiorly.example')).toBe('clinic-demo.test.kiorly.example');
    const z = ['kiorly.example', 'test.kiorly.example'];
    expect(parseIncludedHost('clinic-demo.test.kiorly.example', z)).toEqual({ slug: 'clinic-demo', zone: 'test.kiorly.example' });
    expect(parseIncludedHost('a.b.kiorly.example', z)).toBeNull(); expect(parseIncludedHost('kiorly.example', z)).toBeNull(); expect(parseIncludedHost('other.example', z)).toBeNull();
  });
});
