import { MARKETPLACE_OWNED_DELEGATES, readViews } from '@kiorly/platform/common/ports/owner-reads.port';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { verifyKiorlyRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { encryptField } from '@kiorly/platform/common/crypto';
import { HttpVerticalAdapter, VERTICAL_API_PATH } from '../src/verticals/verticals-http.adapter';
import { VerticalPortError } from '../src/verticals/verticals.port';

/**
 * The real verticals adapter (VERTICALS_MODE=real) against stub product servers: every call is HMAC-signed with the registration's key (verifiable with the contract's
 * verifyKiorlyRequest), goes to `/vertical/v1` on that registration, names the organisation, and maps answers: 4xx keep the provider's code (FEATURE_DISABLED with its
 * key), 5xx and network failures are transient. One Dental deployment down never hides the others. SYNTHETIC: stub servers only, not a live product.
 */
type Seen = { method: string; path: string; org: string | undefined; key: string | undefined; ok: boolean; body: string };
function stub(secret: string, reply: (req: IncomingMessage, body: string) => { status: number; json?: unknown }) {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      const path = new URL(req.url!, 'http://x').pathname;
      const v = verifyKiorlyRequest({ headers: req.headers as Record<string, string>, method: req.method!, path, body: body || undefined, secret });
      seen.push({ method: req.method!, path, org: req.headers['x-kiorly-org-ref'] as string | undefined, key: req.headers['idempotency-key'] as string | undefined, ok: v.ok, body });
      const r = reply(req, body);
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(r.json === undefined ? '' : JSON.stringify(r.json));
    });
  });
  return { seen, server, start: () => new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))), stop: () => new Promise((ok) => server.close(ok)) };
}

describe('verticals HTTP adapter against stub products (wc-patient)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const register = (id: string, baseUrl: string, secret: string, active = true) => c.prisma.partnerRegistration.create({ data: { id, kind: 'DENTAL', name: id, baseUrl, clientKey: `ck_${id}`, clientSecretEnc: encryptField(secret), webhookSecretEnc: encryptField('wh'), active } });

  it('signs every call with the registration key, targets /vertical/v1 and the organisation, and keeps the provider\'s answers', async () => {
    const s = stub('sec_a', (req) => {
      const p = new URL(req.url!, 'http://x').pathname;
      if (p.endsWith('/providers')) return { status: 200, json: { items: [{ orgRef: 'org-a', name: 'A', timezone: 'Africa/Cairo', homeVisits: false }] } };
      if (p.endsWith('/holds')) return { status: 201, json: { holdId: 'h1', status: 'HELD', expiresAt: '2030-01-01T00:00:00Z' } };
      if (p.endsWith('/services')) return { status: 403, json: { code: 'FEATURE_DISABLED', key: 'dental.online_booking', scope: 'org', message: 'off' } };
      if (p.includes('/programmes/')) return { status: 200, json: {} };
      return { status: 500, json: { message: 'boom' } };
    });
    const base = await s.start();
    try {
      await register('pr_dental_a', base, 'sec_a');
      const a = new HttpVerticalAdapter(c.prisma, readViews(c.prisma, MARKETPLACE_OWNED_DELEGATES));
      expect(await a.providers('DENTAL')).toEqual([expect.objectContaining({ orgRef: 'org-a', product: 'DENTAL', registrationId: 'pr_dental_a' })]);
      const t = { product: 'DENTAL' as const, registrationId: 'pr_dental_a', orgRef: 'org-a' };
      expect(await a.createHold(t, { holdRef: 'kxh_1', serviceRef: 's', startsAt: '2030-01-01T08:00:00Z', endsAt: '2030-01-01T08:30:00Z', patientRef: 'kxpr_x', channel: 'KIORLY_APP' })).toMatchObject({ holdId: 'h1', status: 'HELD' });
      const hold = s.seen.find((x) => x.path.endsWith('/holds'))!;
      expect(hold).toMatchObject({ method: 'POST', path: `${VERTICAL_API_PATH}/holds`, org: 'org-a', ok: true });
      expect(JSON.parse(hold.body)).toEqual({ holdRef: 'kxh_1', product: 'DENTAL', orgRef: 'org-a', serviceRef: 's', startsAt: '2030-01-01T08:00:00Z', endsAt: '2030-01-01T08:30:00Z', channel: 'KIORLY_APP', patientRef: 'kxpr_x' }); // matches the 1.56.0 request schema (no name, no phone)
      await expect(a.services(t)).rejects.toMatchObject({ code: 'FEATURE_DISABLED', status: 403, transient: false, details: { key: 'dental.online_booking', scope: 'org' } });
      await expect(a.plans(t, 'kxpr_x')).rejects.toMatchObject({ code: 'UNREACHABLE', transient: true });
      await a.logAdherence(t, 'hep 1', { patientRef: 'kxpr_x', date: '2030-01-01', exerciseRef: 'e', done: 1, tickRef: 'kxt_1' });
      expect(s.seen.find((x) => x.path.includes('/programmes/'))).toMatchObject({ path: `${VERTICAL_API_PATH}/programmes/hep%201/adherence`, key: 'kxt_1', ok: true });
      expect(s.seen.every((x) => x.ok)).toBe(true); // every request verifies with the contract's HMAC scheme
    } finally { await s.stop(); }
  });

  it('one Dental deployment down never hides another; an unknown or paused registration is not called; the network failing is transient', async () => {
    const up = stub('sec_up', () => ({ status: 200, json: { items: [{ orgRef: 'org-up', name: 'Up', timezone: 'Africa/Cairo', homeVisits: false }] } }));
    const down = stub('sec_down', () => ({ status: 503, json: {} }));
    const [u, d] = [await up.start(), await down.start()];
    try {
      await register('pr_dental_down', d, 'sec_down');
      await register('pr_dental_up', u, 'sec_up');
      await register('pr_dental_paused', u, 'sec_up', false);
      const a = new HttpVerticalAdapter(c.prisma, readViews(c.prisma, MARKETPLACE_OWNED_DELEGATES));
      expect((await a.providers('DENTAL')).map((p) => p.orgRef)).toEqual(['org-up']);
      expect(up.seen).toHaveLength(1); // the paused registration was not called
      await expect(a.services({ product: 'DENTAL', registrationId: 'pr_nope', orgRef: 'o' })).rejects.toMatchObject({ code: 'PROVIDER_NOT_REGISTERED', transient: false });
      await register('pr_dental_gone', 'http://127.0.0.1:1', 'x');
      const err = await a.services({ product: 'DENTAL', registrationId: 'pr_dental_gone', orgRef: 'o' }).catch((e) => e);
      expect(err).toBeInstanceOf(VerticalPortError);
      expect(err).toMatchObject({ code: 'UNREACHABLE', transient: true });
    } finally { await up.stop(); await down.stop(); }
  });
});
