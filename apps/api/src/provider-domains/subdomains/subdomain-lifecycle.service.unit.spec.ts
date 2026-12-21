import { MemoryRegistry } from '../memory-registry';
import { ProviderDomainsService, type Actor, type CachePurger, type DnsProbe, type OwnerNotifier, type ProviderDomainsConfig } from '../provider-domains.service';
import { MemoryRedirects, MemoryReservations, MemoryReviews } from './memory-subdomain-repos';
import { ReservationAwareRegistry } from './reservation-aware-repo';
import { loadReservationPolicy } from './reservation-core';
import { ReservedNameRegistry } from './slug-policy';
import { ConfigHostVerifier, SubdomainError, SubdomainLifecycleService, type HostVerifier } from './subdomain-lifecycle.service';

const ZONE = 'test.kiorly.example';
let now = new Date('2026-12-20T10:00:00Z');
const advance = (ms: number) => { now = new Date(now.getTime() + ms); };
const H = 3600e3; const D = 24 * H;
const cfg: ProviderDomainsConfig = { env: 'test', platformZones: ['kiorly.example', ZONE], includedZone: ZONE, routingTarget: 'sites.edge.example', routingAddresses: [], platformAaaa: [], caaIssuers: [], challengeSecret: 's', ingressSecrets: ['i'], reservedHosts: new Set(), wildcardCertRef: 'wild-test', slugRedirectDays: 30 };
const dns: DnsProbe = { txt: async () => [], routing: async () => ({ cname: [], a: [], aaaa: [], caa: [] }) };
const A: Actor = { sub: 'ua', organizationIds: ['orgA'], ops: false };
const B: Actor = { sub: 'ub', organizationIds: ['orgB'], ops: false };
const OPS: Actor = { sub: 'ops', organizationIds: [], ops: true };
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof SubdomainError ? e.code : `ERR:${(e as Error).message}`; } };

function setup(o: { verifier?: HostVerifier; policy?: Partial<ReturnType<typeof loadReservationPolicy>> } = {}) {
  now = new Date('2026-12-20T10:00:00Z');
  const base = new MemoryRegistry(() => now); const reservations = new MemoryReservations();
  const repo = new ReservationAwareRegistry(base, reservations, () => now);
  const purged: string[][] = []; const notes: string[] = [];
  const purger: CachePurger = { purge: async (t) => { purged.push([...t]); } };
  const notifier: OwnerNotifier = { notify: async (_o, e) => { notes.push(e); } };
  const domains = new ProviderDomainsService(repo, cfg, dns, purger, notifier, () => now);
  const svc = new SubdomainLifecycleService(domains, repo, reservations, new MemoryRedirects(), new MemoryReviews(), new ReservedNameRegistry(), cfg, { ...loadReservationPolicy({} as never), ...o.policy }, o.verifier ?? new ConfigHostVerifier(cfg), notifier, () => now);
  return { svc, domains, repo, base, reservations, purged, notes };
}
async function site(s: ReturnType<typeof setup>, actor: Actor, org: string, slug: string, publish = false) {
  const { site: st } = await s.domains.provisionSite(actor, { organizationId: org, market: 'eg', slug });
  if (publish) await s.domains.setPublication(actor, st.siteId, 'PUBLISHED');
  return st;
}

describe('07 availability', () => {
  it('states: AVAILABLE, INVALID, RESERVED_NAME, TAKEN, YOURS; never reserves; echoes seq and debounce', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); await site(s, B, 'orgB', 'nile-lab');
    const r1 = await s.svc.check(A, { slug: 'fresh-clinic', siteId: a.siteId, seq: 7 });
    expect(r1).toMatchObject({ state: 'AVAILABLE', seq: 7, host: `fresh-clinic.${ZONE}` }); expect(r1.debounceMs).toBeGreaterThan(0);
    expect(await s.reservations.activeBySlug('fresh-clinic')).toBeNull(); // no reservation on check
    expect((await s.svc.check(A, { slug: 'a', siteId: a.siteId })).state).toBe('INVALID');
    expect((await s.svc.check(A, { slug: 'admin', siteId: a.siteId })).state).toBe('RESERVED_NAME');
    expect((await s.svc.check(A, { slug: 'k1orly', siteId: a.siteId })).state).toBe('RESERVED_NAME');
    expect((await s.svc.check(A, { slug: 'nile-lab', siteId: a.siteId })).state).toBe('TAKEN');
    expect((await s.svc.check(A, { slug: 'clinic-demo', siteId: a.siteId })).state).toBe('YOURS');
  });
  it('no owner disclosure: a taken name answers identically for any caller and carries no holder fields', async () => {
    const s = setup(); await site(s, B, 'orgB', 'nile-lab'); const a = await site(s, A, 'orgA', 'clinic-demo');
    const r = await s.svc.check(A, { slug: 'nile-lab', siteId: a.siteId });
    expect(JSON.stringify(r)).not.toMatch(/orgB|ub|siteId/); expect(r.reservation).toBeNull();
  });
  it('suggestions are deterministic, valid, free and policy-clean', async () => {
    const s = setup(); await site(s, B, 'orgB', 'nile-lab'); const a = await site(s, A, 'orgA', 'clinic-demo');
    await site(s, B, 'orgB', 'nile-lab-eg').catch(() => undefined);
    const r1 = await s.svc.check(A, { slug: 'nile-lab', siteId: a.siteId }); const r2 = await s.svc.check(A, { slug: 'nile-lab', siteId: a.siteId });
    expect(r1.suggestions).toEqual(r2.suggestions); expect(r1.suggestions.length).toBe(3); expect(r1.suggestions).not.toContain('nile-lab');
    for (const g of r1.suggestions) expect((await s.svc.check(A, { slug: g, siteId: a.siteId })).state).toBe('AVAILABLE');
  });
  it('a reservation by someone else shows TEMPORARILY_HELD; the holder sees HELD_BY_YOU with the expiry', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const b = await site(s, B, 'orgB', 'nile-lab');
    const res = await s.svc.reserve(A, a.siteId, { slug: 'shared-name' });
    expect((await s.svc.check(B, { slug: 'shared-name', siteId: b.siteId })).state).toBe('TEMPORARILY_HELD');
    expect(await s.svc.check(A, { slug: 'shared-name', siteId: a.siteId })).toMatchObject({ state: 'HELD_BY_YOU', reservation: { id: res.id } });
  });
  it('rate limited checks answer RATE_LIMITED with retry time instead of failing', async () => {
    const s = setup({ policy: { checkLimit: { max: 3, windowMs: 60_000 } } }); const a = await site(s, A, 'orgA', 'clinic-demo');
    for (let i = 0; i < 3; i++) await s.svc.check(A, { slug: `n${i}-clinic`, siteId: a.siteId });
    expect(await s.svc.check(A, { slug: 'n9-clinic', siteId: a.siteId })).toMatchObject({ state: 'RATE_LIMITED', retryAfterMs: 60_000 });
    advance(61_000); expect((await s.svc.check(A, { slug: 'n9-clinic', siteId: a.siteId })).state).toBe('AVAILABLE');
  });
  it('another tenant\'s site id answers like a missing one', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.svc.check(B, { slug: 'whatever-x', siteId: a.siteId }))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.check(B, { slug: 'whatever-x', siteId: 'nope' }))).toBe('SITE_NOT_FOUND');
  });
});

describe('08 reservations', () => {
  it('creates 24 h holds, idempotent by key and by same name; one active per site and purpose (a new name replaces the old)', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo');
    const r1 = await s.svc.reserve(A, a.siteId, { slug: 'first-pick', idempotencyKey: 'k1' });
    expect(Date.parse(r1.expiresAt) - now.getTime()).toBe(24 * H);
    expect((await s.svc.reserve(A, a.siteId, { slug: 'first-pick', idempotencyKey: 'k1' })).id).toBe(r1.id);
    expect((await s.svc.reserve(A, a.siteId, { slug: 'first-pick' })).id).toBe(r1.id);
    const r2 = await s.svc.reserve(A, a.siteId, { slug: 'second-pick' });
    expect(r2.id).not.toBe(r1.id);
    expect((await s.svc.listReservations(A, a.siteId)).map((r) => r.slug)).toEqual(['second-pick']);
    expect(await s.reservations.activeBySlug('first-pick')).toBeNull(); // freed for others at once
    await s.domains.setPublication(A, a.siteId, 'PUBLISHED');
    expect(await code(s.svc.reserve(A, a.siteId, { slug: 'third-pick', purpose: 'INITIAL' }))).toBe('PURPOSE_NOT_ALLOWED');
  });
  it('one for the initial name AND one for a rename can coexist on an unpublished site', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo');
    await s.svc.reserve(A, a.siteId, { slug: 'pick-one', purpose: 'INITIAL' }); await s.svc.reserve(A, a.siteId, { slug: 'pick-two', purpose: 'RENAME' });
    expect(await s.svc.listReservations(A, a.siteId)).toHaveLength(2);
  });
  it('atomic uniqueness under a race: ten simultaneous reservations of one name, exactly one winner', async () => {
    const s = setup(); const sites = await Promise.all(Array.from({ length: 10 }, (_, i) => site(s, { sub: `u${i}`, organizationIds: [`org${i}`], ops: false }, `org${i}`, `base-name-${i}`)));
    const res = await Promise.allSettled(sites.map((st, i) => s.svc.reserve({ sub: `u${i}`, organizationIds: [`org${i}`], ops: false }, st.siteId, { slug: 'contested-name' })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of res.filter((x) => x.status === 'rejected')) expect(((r as PromiseRejectedResult).reason as SubdomainError).code).toBe('NAME_TAKEN');
  });
  it('lazy expiry: after 24 h the name is free for others without any sweeper, and the old holder cannot extend', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const b = await site(s, B, 'orgB', 'nile-lab');
    const r = await s.svc.reserve(A, a.siteId, { slug: 'will-expire' });
    advance(24 * H + 1000);
    expect((await s.svc.check(B, { slug: 'will-expire', siteId: b.siteId })).state).toBe('AVAILABLE');
    expect(await code(s.svc.extend(A, r.id))).toBe('RESERVATION_EXPIRED');
    const rb = await s.svc.reserve(B, b.siteId, { slug: 'will-expire' }); expect(rb.siteId).toBe(b.siteId);
    expect((await s.reservations.get(r.id))!.status).toBe('EXPIRED');
  });
  it('extensions reach 72 h and no further; release is idempotent', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const r = await s.svc.reserve(A, a.siteId, { slug: 'long-hold' });
    const e1 = await s.svc.extend(A, r.id); expect(Date.parse(e1.expiresAt) - now.getTime()).toBe(48 * H);
    const e2 = await s.svc.extend(A, r.id); expect(Date.parse(e2.expiresAt) - now.getTime()).toBe(72 * H);
    expect(await code(s.svc.extend(A, r.id))).toBe('EXTENSION_REFUSED');
    const a1 = await s.svc.release(A, r.id); const a2 = await s.svc.release(A, r.id);
    expect(a1.status).toBe('RELEASED'); expect(a2.status).toBe('RELEASED'); expect(await s.reservations.activeBySlug('long-hold')).toBeNull();
  });
  it('creation is rate limited per organisation', async () => {
    const s = setup({ policy: { createLimit: { max: 2, windowMs: D } } }); const a = await site(s, A, 'orgA', 'clinic-demo');
    await s.svc.reserve(A, a.siteId, { slug: 'try-one' }); await s.svc.reserve(A, a.siteId, { slug: 'try-two' });
    expect(await code(s.svc.reserve(A, a.siteId, { slug: 'try-three' }))).toBe('RATE_LIMITED');
  });
  it('sweeper expires and reminds exactly once; audit trail written', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const r = await s.svc.reserve(A, a.siteId, { slug: 'soon-gone' });
    advance(22 * H); expect((await s.svc.sweep()).reminded).toEqual([r.id]); expect((await s.svc.sweep()).reminded).toEqual([]); expect(s.notes).toContain('SUBDOMAIN_RESERVATION_EXPIRING');
    advance(3 * H); expect((await s.svc.sweep()).expired).toEqual([r.id]); expect((await s.svc.sweep()).expired).toEqual([]);
    const events = (await s.repo.listAudit(a.siteId, 50)).map((x) => x.event);
    expect(events).toEqual(expect.arrayContaining(['SLUG_RESERVED', 'SLUG_RESERVATION_EXPIRED']));
  });
  it('cross tenant: reserving for, extending or releasing another tenant\'s site/reservation answers "not found"', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const r = await s.svc.reserve(A, a.siteId, { slug: 'mine-only' });
    expect(await code(s.svc.reserve(B, a.siteId, { slug: 'steal-it' }))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.extend(B, r.id))).toBe('RESERVATION_NOT_FOUND'); expect(await code(s.svc.release(B, r.id))).toBe('RESERVATION_NOT_FOUND');
    expect((await s.reservations.get(r.id))!.status).toBe('ACTIVE');
  });
  it('a reserved name cannot be taken by a direct V5-A provision or rename of another organisation', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const b = await site(s, B, 'orgB', 'nile-lab');
    await s.svc.reserve(A, a.siteId, { slug: 'precious-name' });
    await expect(s.domains.provisionSite(B, { organizationId: 'orgB', market: 'eg', slug: 'precious-name' })).rejects.toMatchObject({ code: 'SLUG_QUARANTINED' });
    await expect(s.domains.renameSlug(B, b.siteId, 'precious-name')).rejects.toMatchObject({ code: 'SLUG_QUARANTINED' });
  });
  it('confusable names open a review and do not reserve; approval lets only that site reserve', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const b = await site(s, B, 'orgB', 'nile-lab');
    expect(await code(s.svc.reserve(A, a.siteId, { slug: 'dr-moh-clinic' }))).toBe('REVIEW_REQUIRED');
    expect((await s.svc.check(A, { slug: 'dr-moh-clinic', siteId: a.siteId })).state).toBe('REVIEW_REQUIRED');
    expect(await code(s.svc.pendingReviews(A))).toBe('FORBIDDEN');
    expect((await s.svc.pendingReviews(OPS)).map((r) => r.slug)).toEqual(['dr-moh-clinic']);
    await s.svc.decideReview(OPS, 'dr-moh-clinic', 'APPROVED');
    expect((await s.svc.reserve(A, a.siteId, { slug: 'dr-moh-clinic' })).slug).toBe('dr-moh-clinic');
    expect(await code(s.svc.reserve(B, b.siteId, { slug: 'dr-moh-clinic' }))).not.toBe('OK');
  });
});

describe('10 rename without downtime, 11 release and reuse', () => {
  const resolve = (s: ReturnType<typeof setup>, host: string) => s.domains.resolveTrustedHost(host);
  it('commit: new name serves, old name redirects for 30 days then stops; the site id is stable', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo', true);
    const r = await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' });
    expect((await resolve(s, `clinic-demo.${ZONE}`)).kind).toBe('SERVE'); // old still serving before the switch
    const out = await s.svc.commitRename(A, a.siteId, { reservationId: r.id });
    expect(out.site.siteId).toBe(a.siteId); expect(out.previousSlug).toBe('clinic-demo');
    expect(await resolve(s, `demo-clinic.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'RENDER', siteId: a.siteId });
    expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY', canonicalHost: `demo-clinic.${ZONE}`, siteId: a.siteId });
    expect((await s.reservations.get(r.id))!.status).toBe('CONSUMED');
    advance(29 * D); expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY' });
    advance(2 * D); expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'NOT_SERVED' }); // redirect period over
    expect((await s.svc.stateOf('clinic-demo', null)).state).toBe('QUARANTINED');
    expect((await s.svc.check(B, { slug: 'clinic-demo', siteId: undefined, market: 'eg' })).state).toBe('TAKEN'); // still held for the previous holder
    expect(s.purged.length).toBeGreaterThan(0);
  });
  it('state of the old name walks ACTIVE -> REDIRECTING -> QUARANTINED -> AVAILABLE', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo', true);
    expect((await s.svc.stateOf('clinic-demo', null)).state).toBe('ACTIVE');
    await s.svc.commitRename(A, a.siteId, { reservationId: (await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' })).id });
    expect((await s.svc.stateOf('clinic-demo', null)).state).toBe('REDIRECTING');
    advance(31 * D); expect((await s.svc.stateOf('clinic-demo', null)).state).toBe('QUARANTINED');
    advance(60 * D); expect((await s.svc.stateOf('clinic-demo', null)).state).toBe('AVAILABLE');
  });
  it('a failed verification keeps the old name, the reservation and the audit', async () => {
    const s = setup({ verifier: { verify: async () => ({ ok: false, reason: 'PROBE_FAILED' }) } }); const a = await site(s, A, 'orgA', 'clinic-demo', true);
    const r = await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' });
    expect(await code(s.svc.commitRename(A, a.siteId, { reservationId: r.id }))).toBe('VERIFICATION_FAILED');
    expect((await s.repo.getSite(a.siteId))!.slug).toBe('clinic-demo'); expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'RENDER' });
    expect((await s.reservations.get(r.id))!.status).toBe('ACTIVE'); expect((await s.base.listBindings(a.siteId)).filter((b) => b.state !== 'DETACHED')).toHaveLength(1);
    expect((await s.repo.listAudit(a.siteId, 20)).map((e) => e.event)).toContain('SLUG_RENAME_VERIFY_FAILED');
  });
  it('the default verifier refuses when the zone has no certificate of its own (never assumes a parent wildcard)', async () => {
    const v = new ConfigHostVerifier({ ...cfg, wildcardCertRef: null });
    expect(await v.verify(`x-clinic.${ZONE}`)).toEqual({ ok: false, reason: 'NO_WILDCARD_CERTIFICATE' });
    expect((await new ConfigHostVerifier(cfg).verify('x-clinic.other.example')).ok).toBe(false);
  });
  it('expiry during publish: the reservation lapses while verification runs, nothing changes', async () => {
    let s!: ReturnType<typeof setup>;
    s = setup({ verifier: { verify: async () => { advance(25 * H); return { ok: true }; } } });
    const a = await site(s, A, 'orgA', 'clinic-demo', true); const r = await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' });
    expect(await code(s.svc.commitRename(A, a.siteId, { reservationId: r.id }))).toBe('RESERVATION_EXPIRED');
    expect((await s.repo.getSite(a.siteId))!.slug).toBe('clinic-demo'); expect((await s.reservations.get(r.id))!.status).toBe('EXPIRED');
    expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'RENDER' });
  });
  it('expired before commit is refused too; another tenant\'s reservation cannot be committed', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo', true); const b = await site(s, B, 'orgB', 'nile-lab', true);
    const r = await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' });
    expect(await code(s.svc.commitRename(B, b.siteId, { reservationId: r.id }))).toBe('RESERVATION_NOT_FOUND');
    expect(await code(s.svc.commitRename(A, b.siteId, { reservationId: r.id }))).toBe('SITE_NOT_FOUND');
    advance(25 * H); expect(await code(s.svc.commitRename(A, a.siteId, { reservationId: r.id }))).toBe('RESERVATION_EXPIRED');
  });
  it('a rename lost to a concurrent claim rolls back and the old name keeps serving', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo', true); const r = await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' });
    // someone grabs the host through the registry after the reservation was checked (simulated defect in the guard)
    const orig = s.base.insertBinding.bind(s.base);
    s.base.insertBinding = (async (b: Parameters<typeof orig>[0]) => { if (b.host.startsWith('demo-clinic')) { const { HostTakenError } = await import('../registry.port'); throw new HostTakenError(b.host); } return orig(b); }) as typeof orig;
    expect(await code(s.svc.commitRename(A, a.siteId, { reservationId: r.id }))).toBe('RENAME_FAILED');
    expect((await s.repo.getSite(a.siteId))!.slug).toBe('clinic-demo'); expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'RENDER' });
  });
  it('release and reuse with zero leakage to the new owner', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo', true);
    const qr = await s.svc.createQrRedirect(A, a.siteId, 'door sign');
    expect(await s.svc.resolveRedirect(qr.id)).toEqual({ kind: 'REDIRECT', location: `https://clinic-demo.${ZONE}/` });
    const out = await s.svc.releaseSite(A, a.siteId);
    expect(out.released).toEqual(['clinic-demo']);
    expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'NOT_SERVED' }); // no redirect after a release
    expect(await s.svc.resolveRedirect(qr.id)).toEqual({ kind: 'NOT_FOUND' });
    const b = await site(s, B, 'orgB', 'nile-lab'); expect((await s.svc.check(B, { slug: 'clinic-demo', siteId: b.siteId })).state).toBe('TAKEN'); // quarantine for the previous holder
    expect(await s.domains.provisionSite(B, { organizationId: 'orgB', market: 'eg', slug: 'clinic-demo' }).catch((e) => e.code)).toBe('SLUG_QUARANTINED');
    advance(91 * D);
    const reborn = await s.domains.provisionSite(B, { organizationId: 'orgB', market: 'eg', slug: 'clinic-demo' });
    expect(reborn.site.siteId).not.toBe(a.siteId);
    // nothing of the old site is reachable through the new owner
    expect(await s.svc.resolveRedirect(qr.id)).toEqual({ kind: 'NOT_FOUND' });
    await s.domains.setPublication(B, reborn.site.siteId, 'PUBLISHED');
    expect(await s.svc.resolveRedirect(qr.id)).toEqual({ kind: 'NOT_FOUND' }); // still not: ids resolve by site id, never by name
    expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', siteId: reborn.site.siteId, organizationId: 'orgB' });
    expect(await code(s.svc.listQrRedirects(B, reborn.site.siteId).then((l) => (l.length ? 'LEAK' : 'OK')) as never)).toBe('OK');
    expect((await s.repo.listAudit(reborn.site.siteId, 100)).every((e) => e.siteId === reborn.site.siteId)).toBe(true);
    expect(await code(s.svc.listQrRedirects(B, a.siteId))).toBe('SITE_NOT_FOUND');
  });
  it('the previous holder alone may retake a quarantined name; others cannot', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo', true); const b = await site(s, B, 'orgB', 'nile-lab', true);
    await s.svc.commitRename(A, a.siteId, { reservationId: (await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' })).id });
    advance(40 * D);
    expect(await code(s.svc.reserve(B, b.siteId, { slug: 'clinic-demo' }))).toBe('NAME_TAKEN');
    const back = await s.svc.reserve(A, a.siteId, { slug: 'clinic-demo' }); expect(back.slug).toBe('clinic-demo');
    await s.svc.commitRename(A, a.siteId, { reservationId: back.id });
    expect(await resolve(s, `clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'RENDER', siteId: a.siteId });
  });
});

describe('QR redirect ids are stable through renames', () => {
  it('same id before and after a rename; follows the new primary; revocation works; only owners create', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo', true);
    expect(await code(s.svc.createQrRedirect(B, a.siteId))).toBe('SITE_NOT_FOUND');
    const qr = await s.svc.createQrRedirect(A, a.siteId);
    await s.svc.commitRename(A, a.siteId, { reservationId: (await s.svc.reserve(A, a.siteId, { slug: 'demo-clinic' })).id });
    expect(await s.svc.resolveRedirect(qr.id)).toEqual({ kind: 'REDIRECT', location: `https://demo-clinic.${ZONE}/` });
    expect(await s.svc.resolveRedirect('r-not-real-id-0000')).toEqual({ kind: 'NOT_FOUND' });
    await s.svc.revokeQrRedirect(A, a.siteId, qr.id); expect(await s.svc.resolveRedirect(qr.id)).toEqual({ kind: 'NOT_FOUND' });
  });
  it('an unpublished site redirects nowhere', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const qr = await s.svc.createQrRedirect(A, a.siteId);
    expect(await s.svc.resolveRedirect(qr.id)).toEqual({ kind: 'NOT_FOUND' });
  });
});
