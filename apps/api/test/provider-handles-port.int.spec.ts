import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createCtx, seedProvider, TestCtx } from './harness';
import { PORT_PATH_PREFIX } from '@kiorly/platform/service-ports/service-ports-public';
import { signPortRequest } from '@kiorly/platform/service-ports/port-signing';
import { encodeWire } from '@kiorly/platform/service-ports/port-wire-codec';

/**
 * Callee side of the provider service handles over the signed HTTP boundary: the marketplace (stand-in below) calls
 * service-handle-provider.read/command with a signed request and the provider's OWN SVC bindings answer. The contract is
 * kiorly-backend-components docs/PROVIDER_PORTS_WIRE_CONTRACT.md. Needs the SERVE flag and the pair secret before the app boots.
 */
const SECRET = randomBytes(24).toString('hex');
const PORT = 'service-handle-provider';

describe('provider service handles over signed ports (callee side)', () => {
  let c: TestCtx; let listingId: string;
  beforeAll(async () => {
    process.env.SEPARATION_PORT_SERVICE_HANDLE_PROVIDER_SERVE = 'true';
    process.env.SEPARATION_PORT_SECRET = SECRET;
    process.env.SEPARATION_PORT_ALLOWED_CALLERS = 'marketplace'; // the provider answers only the marketplace on its handle ports
    c = await createCtx();
    listingId = await seedProvider(c, { id: 'lst_port', clinicianId: 'dr_port', nameEn: 'Dr Port Test', specialty: 'dermatology', fee: 300, area: 'Maadi' });
  });
  afterAll(async () => { await c.close(); delete process.env.SEPARATION_PORT_SERVICE_HANDLE_PROVIDER_SERVE; delete process.env.SEPARATION_PORT_SECRET; delete process.env.SEPARATION_PORT_ALLOWED_CALLERS; });

  const call = (op: 'read' | 'command', body: Record<string, unknown>, o: { secret?: string; key?: string; now?: number } = {}) => {
    const raw = JSON.stringify(body);
    const path = `${PORT_PATH_PREFIX}/${PORT}/${op}`;
    const s = signPortRequest({ caller: 'marketplace', secret: o.secret ?? SECRET, method: 'POST', path, body: raw, idempotencyKey: o.key, now: o.now });
    return request(c.app.getHttpServer()).post(path).set({ ...s.headers, 'content-type': 'application/json' }).send(raw);
  };

  it('a signed read answers from the provider\'s own catalog binding', async () => {
    const r = await call('read', { key: 'catalog', method: 'getRow', args: [listingId] });
    expect(r.status).toBe(200);
    expect(r.body.result.id).toBe(listingId);
  });

  it('the owner\'s own 404 crosses unchanged (definitive answer, not a transport failure)', async () => {
    const r = await call('read', { key: 'catalog', method: 'getRow', args: ['lst_does_not_exist'] });
    expect(r.status).toBe(404);
  });

  it('a method that is not exposed is 403 OP_NOT_ALLOWED, a command on the read op too', async () => {
    expect((await call('read', { key: 'catalog', method: 'syncOnce', args: [] })).body.code).toBe('OP_NOT_ALLOWED');
    expect((await call('read', { key: 'booking', method: 'createIntent', args: [] })).status).toBe(403);
    expect((await call('read', { key: 'notAHandle', method: 'x', args: [] })).status).toBe(403);
  });

  it('stage 1 reads: catalog.careTypeEnabled and catalog.slots answer from the provider binding (Dates cross wire-encoded)', async () => {
    const care = await call('read', { key: 'catalog', method: 'careTypeEnabled', args: ['PRIMARY_CARE', 'EG'] });
    expect(care.status).toBe(200);
    expect(typeof care.body.result.enabled).toBe('boolean');
    const row = (await call('read', { key: 'catalog', method: 'getRow', args: [listingId] })).body.result;
    const from = new Date(Date.now() + 24 * 3600_000), to = new Date(from.getTime() + 7 * 86400_000);
    const slots = await call('read', { key: 'catalog', method: 'slots', args: encodeWire([row, 'type_1', from, to, {}]) });
    expect(slots.status).not.toBe(403); // exposed: the owner may still answer with its own definitive error, never OP_NOT_ALLOWED
    expect(slots.status).not.toBe(401);
  });

  it('stage 1 reads: surveys.verify and surveys.displayName are exposed; an invalid link is the owner\'s own 404', async () => {
    const bad = await call('read', { key: 'surveys', method: 'verify', args: ['not-a-survey-token'] });
    expect(bad.status).toBe(404);
    expect(bad.body.code).toBe('SURVEY_INVALID');
    const name = await call('read', { key: 'surveys', method: 'displayName', args: [{ orgName: 'Port Test Clinic', providerRef: null, clientKey: 'ck', orgRef: 'org_port' }] });
    expect(name.status).toBe(200);
  });

  it('stage 1 reads: lab.searchTests, lab.quoteFor and pharmacy.pharmacies, pharmacy.erxHandoffState are exposed and reach the provider binding', async () => {
    for (const [key, method, args] of [['lab', 'searchTests', [{}]], ['lab', 'quoteFor', ['lab_x', ['T1'], 'WALK_IN']], ['pharmacy', 'pharmacies', []], ['pharmacy', 'erxHandoffState', ['reg_x', ['rx_1']]]] as const) {
      const r = await call('read', { key, method, args: encodeWire(args) });
      expect([401, 403]).not.toContain(r.status); // exposed and authenticated; no partner is connected in this test, so the owner answers with its own result or definitive error
      expect(r.body.code).not.toBe('OP_NOT_ALLOWED');
      expect(r.body.code).not.toBe('PORT_NOT_SERVED');
    }
  });

  it('stage 2 commands: exposed, an idempotency key is required, the same key replays, the same key with another body is refused', async () => {
    const body = { key: 'catalog', method: 'track', args: encodeWire(['port_test_event', { specialtyCode: 'dermatology', market: 'EG' }]) };
    expect((await call('command', body)).status).toBe(400); // IDEMPOTENCY_KEY_REQUIRED
    const k = randomUUID();
    const first = await call('command', body, { key: k });
    expect([401, 403]).not.toContain(first.status);
    expect(first.body.code).not.toBe('OP_NOT_ALLOWED');
    if (first.status === 200) {
      const again = await call('command', body, { key: k });
      expect(again.status).toBe(200);
      expect(again.headers['x-idempotent-replay']).toBe('true');
    }
    const other = await call('command', { ...body, args: encodeWire(['port_test_other', {}]) }, { key: k });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('stage 2 commands: surveys.recordFromReview with an invalid link is the owner\'s definitive 404 and replays the same answer for the same key', async () => {
    const body = { key: 'surveys', method: 'recordFromReview', args: ['not-a-survey-token', 9] };
    const k = randomUUID();
    const first = await call('command', body, { key: k });
    expect(first.status).toBe(404);
    const again = await call('command', body, { key: k });
    expect(again.status).toBe(404);
    expect(again.body.code).toBe(first.body.code);
  });

  it('stage 2 commands: waitlist.join is exposed and reaches the provider binding', async () => {
    const r = await call('command', { key: 'waitlist', method: 'join', args: encodeWire(['sub_port', {}]) }, { key: randomUUID() });
    expect([401, 403]).not.toContain(r.status);
    expect(r.body.code).not.toBe('OP_NOT_ALLOWED');
  });

  it('stays closed: pay commands and any booking method outside the exposed booking-path set are not exposed', async () => {
    for (const [key, method] of [['booking', 'purgeAll'], ['booking', 'completedForReview'], ['pay', 'createDeposit']] as const) { // completedForReview is a READ: refused on the command op
      expect((await call('command', { key, method, args: [] }, { key: randomUUID() })).status).toBe(403);
    }
  });

  it('intent 1: partnerEnrolment.create writes in the provider\'s own transaction, the one-time code is answered once and a replay of the same key answers without it', async () => {
    const body = { key: 'partnerEnrolment', method: 'create', args: encodeWire(['actor_port', { kind: 'CLINIC', label: 'Port test clinic' }]) };
    expect((await call('command', body)).status).toBe(400); // no idempotency key
    const k = `enrol:${randomUUID()}`;
    const first = await call('command', body, { key: k });
    expect(first.status).toBe(200);
    expect(typeof first.body.result.code).toBe('string');
    const again = await call('command', body, { key: k });
    expect(again.status).toBe(200);
    expect(again.body.result.code).toBeNull();
    expect(again.body.result.replayed).toBe(true);
    expect(again.body.result.id).toBe(first.body.result.id);
  });

  it('intent 1: an invalid enrolment is the owner\'s definitive 400 and never a transport failure', async () => {
    const r = await call('command', { key: 'partnerEnrolment', method: 'create', args: encodeWire(['actor_port', { kind: 'NOPE', label: 'x' }]) }, { key: `enrol:${randomUUID()}` });
    expect(r.status).toBe(400);
  });

  it('intent 2: providerRegistry reads and the two db-free methods run in the provider\'s own client', async () => {
    const at = new Date();
    const chk = await call('read', { key: 'providerRegistry', method: 'check', args: encodeWire([{ practitionerId: 'none', facilityId: 'none', procedureId: null, market: 'EG' }, at]) });
    expect(chk.status).toBe(200);
    expect(chk.body.result.eligible).toBe(false);
    const aff = await call('read', { key: 'providerRegistry', method: 'affiliationsFor', args: ['none'] });
    expect(aff.status).toBe(200);
    const not = await call('read', { key: 'providerRegistry', method: 'assertEligible', args: encodeWire([{ accountSub: 'none', facilityId: 'none', procedureId: null, market: 'EG' }, at]) });
    expect(not.status).toBe(409);
    expect(not.body.code).toBe('SURGICAL_NOT_ELIGIBLE');
    const link = await call('command', { key: 'providerRegistry', method: 'linkAccount', args: ['no_such_practitioner', 'sub_port'] }, { key: randomUUID() });
    expect(link.status).toBe(200);
    expect(link.body.result).toBe(false);
  });

  it('intent 2: registry commands are strict, need a key, and an unexposed registry method is 403', async () => {
    const reg = { key: 'providerRegistry', method: 'registerFacility', args: encodeWire([{ sub: 'ops_port', roles: ['ops_admin'] }, {}]) };
    expect((await call('command', reg)).status).toBe(400);
    const bad = await call('command', reg, { key: randomUUID() });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);
    expect(bad.body.code).not.toBe('OP_NOT_ALLOWED');
    expect((await call('read', { key: 'providerRegistry', method: 'publicProfile', args: ['x'] })).status).toBe(403);
    expect((await call('command', { key: 'providerRegistry', method: 'eligibility', args: [] }, { key: randomUUID() })).status).toBe(403);
  });

  it('stage 4 site plans: named reads are exposed, the generic clinic proxy and unexposed commands are not', async () => {
    expect((await call('read', { key: 'sitePlans', method: 'call', args: ['GET', '/plans'] })).status).toBe(403);
    expect((await call('command', { key: 'sitePlans', method: 'call', args: ['POST', '/plans'] }, { key: randomUUID() })).status).toBe(403);
    expect((await call('read', { key: 'sitePlans', method: 'publicPlans', args: ['EG'] })).body.code).not.toBe('OP_NOT_ALLOWED');
    expect((await call('read', { key: 'sitePlans', method: 'clinicPlans', args: [] })).body.code).not.toBe('OP_NOT_ALLOWED');
    expect((await call('read', { key: 'offers', method: 'live', args: [] })).body.code).not.toBe('OP_NOT_ALLOWED');
    expect((await call('command', { key: 'offers', method: 'approve', args: [] })).status).toBe(400); // strict: key required
    expect((await call('command', { key: 'offers', method: 'live', args: [] }, { key: randomUUID() })).status).toBe(403); // a read is not a command
    expect((await call('command', { key: 'planPriceProposals', method: 'invalidate', args: [] }, { key: randomUUID() })).status).toBe(403);
  });

  it('stage 4: professionalCalendar.entries is a read (Dates cross wire-encoded), other calendar methods are not exposed', async () => {
    const from = new Date(), to = new Date(from.getTime() + 7 * 86400_000);
    const r = await call('read', { key: 'professionalCalendar', method: 'entries', args: encodeWire(['pr_none', from, to]) });
    expect(r.status).toBe(200);
    expect((await call('read', { key: 'professionalCalendar', method: 'hours', args: [] })).status).toBe(403);
    expect((await call('command', { key: 'professionalCalendar', method: 'entries', args: [] }, { key: randomUUID() })).status).toBe(403); // a read is not a command
  });

  it('stage 4: partnerOnboarding.pause and resume are strict commands that answer the owner\'s own definitive error', async () => {
    for (const [method, args] of [['pause', ['ops_port', 'conn_none', 'reason']], ['resume', ['ops_port', 'conn_none']]] as const) {
      expect((await call('command', { key: 'partnerOnboarding', method, args })).status).toBe(400); // no key
      const r = await call('command', { key: 'partnerOnboarding', method, args }, { key: randomUUID() });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(r.body.code).not.toBe('OP_NOT_ALLOWED');
    }
    expect((await call('command', { key: 'partnerOnboarding', method: 'approve', args: [] }, { key: randomUUID() })).status).toBe(403);
  });

  it('stage 4: labClient.relayResultDeliveryEvent is exposed as a keyed command; the connection lookup is not', async () => {
    const r = await call('command', { key: 'labClient', method: 'relayResultDeliveryEvent', args: [{ eventId: 'ev_port' }, null] }, { key: `lab-result:ev_port:${randomUUID()}` });
    expect(r.body.code).not.toBe('OP_NOT_ALLOWED');
    expect([401, 403]).not.toContain(r.status);
    expect((await call('command', { key: 'labClient', method: 'conn', args: [] }, { key: randomUUID() })).status).toBe(403);
  });

  it('stage 4: lab relay commands are strict (key required), reach the owner, and the lab read-only lookups stay reads', async () => {
    const fwd = { key: 'lab', method: 'forwardToClinic', args: encodeWire(['order.updated', { sourceRef: 'none' }, 'ev_relay_port']) };
    expect((await call('command', fwd)).status).toBe(400); // no key
    const r = await call('command', fwd, { key: 'lab-relay:order.updated:ev_relay_port' });
    expect(r.body.code).not.toBe('OP_NOT_ALLOWED');
    expect([401, 403]).not.toContain(r.status);
    const note = await call('command', { key: 'lab', method: 'notePerformingLab', args: ['no_such_order', 'no_such_lab'] }, { key: 'lab-note:no_such_order:no_such_lab' });
    expect(note.body.code).not.toBe('OP_NOT_ALLOWED');
    expect([401, 403]).not.toContain(note.status);
    expect((await call('read', { key: 'lab', method: 'forwardToClinic', args: [] })).status).toBe(403); // a command is not a read
  });

  describe('single-token owner ports for BookingIntent (own SERVE flags, default OFF)', () => {
    const tokenCall = (port: string, op: string, body: Record<string, unknown>, o: { key?: string } = {}) => {
      const raw = JSON.stringify(body);
      const path = `${PORT_PATH_PREFIX}/${port}/${op}`;
      const s = signPortRequest({ caller: 'marketplace', secret: SECRET, method: 'POST', path, body: raw, idempotencyKey: o.key });
      return request(c.app.getHttpServer()).post(path).set({ ...s.headers, 'content-type': 'application/json' }).send(raw);
    };

    it('an unserved token port is 404 PORT_NOT_SERVED', async () => {
      expect((await tokenCall('owner-booking-intent-reads', 'count', { args: encodeWire({}) })).status).toBe(404);
      expect((await tokenCall('owner-booking-intent-tx', 'count', { args: encodeWire({}) })).status).toBe(404);
    });
  });

  it('refuses a wrong secret (401), a stale timestamp (401) and a replayed nonce (409)', async () => {
    expect((await call('read', { key: 'catalog', method: 'search', args: [{}] }, { secret: randomBytes(24).toString('hex') })).status).toBe(401);
    expect((await call('read', { key: 'catalog', method: 'search', args: [{}] }, { now: Date.now() - 10 * 60_000 })).status).toBe(401);
    const raw = JSON.stringify({ key: 'catalog', method: 'search', args: [{}] });
    const path = `${PORT_PATH_PREFIX}/${PORT}/read`;
    const s = signPortRequest({ caller: 'marketplace', secret: SECRET, method: 'POST', path, body: raw, nonce: randomUUID() });
    const send = () => request(c.app.getHttpServer()).post(path).set({ ...s.headers, 'content-type': 'application/json' }).send(raw);
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(409);
  });

  it('never exposes money commands; the booking-path commands (createIntent, confirm, ...) are in the handle table since the marketplace booking channels call them (package 2f443717)', async () => {
    for (const [key, method] of [['pay', 'createDeposit'], ['pay', 'refund'], ['booking', 'deleteBooking']] as const) {
      const r = await call('command', { key, method, args: [] }, { key: randomUUID() });
      expect(r.status).toBe(403);
    }
    for (const method of ['createIntent', 'release', 'confirm', 'cancel', 'reschedule', 'depositCheckout']) {
      const r = await call('command', { key: 'booking', method, args: [] }, { key: randomUUID() });
      expect(r.status).not.toBe(403); // exposed: with empty args the owner refuses the input, not the table
    }
  });

  describe('booking-path commands (stage 4: the marketplace channels call them as keyed commands over the signed port)', () => {
    const SIX = ['createIntent', 'release', 'confirm', 'cancel', 'reschedule', 'depositCheckout'];
    const post = (method: string, args: unknown[], o: { key?: string; secret?: string; now?: number; caller?: string; unsigned?: boolean } = {}) => {
      const raw = JSON.stringify({ key: 'booking', method, args: encodeWire(args) });
      const path = `${PORT_PATH_PREFIX}/${PORT}/command`;
      if (o.unsigned) return request(c.app.getHttpServer()).post(path).set({ 'content-type': 'application/json' }).send(raw);
      const s = signPortRequest({ caller: o.caller ?? 'marketplace', secret: o.secret ?? SECRET, method: 'POST', path, body: raw, idempotencyKey: o.key, now: o.now });
      return request(c.app.getHttpServer()).post(path).set({ ...s.headers, 'content-type': 'application/json' }).send(raw);
    };

    it('only the six booking commands (plus the completedForReview read) are exposed; every other booking method and every pay command is 403', async () => {
      for (const m of ['purgeAll', 'deleteBooking', 'reconcileNightlyAll', 'applyEverything', 'completedForReview']) expect([m, (await post(m, [], { key: randomUUID() })).status]).toEqual([m, 403]);
      for (const [key, method] of [['pay', 'createDeposit'], ['pay', 'refund'], ['pay', 'capture'], ['pay', 'payout']] as const) {
        const r = await call('command', { key, method, args: [] }, { key: randomUUID() });
        expect([key + '.' + method, r.status]).toEqual([key + '.' + method, 403]);
      }
      const read = await call('read', { key: 'booking', method: 'completedForReview', args: encodeWire(['sub_none', 'bk_none']) });
      expect([401, 403]).not.toContain(read.status);
      for (const m of SIX) expect([m, (await call('read', { key: 'booking', method: m, args: [] })).status]).toEqual([m, 403]); // a command is not a read
    });

    it('an unsigned call, a bad signature, an expired timestamp and a caller other than the marketplace are refused (401/403), never 200/400', async () => {
      const cases = [
        ['unsigned', await post('confirm', ['s', 'b', {}], { unsigned: true, key: randomUUID() })],
        ['bad signature', await post('confirm', ['s', 'b', {}], { secret: randomBytes(24).toString('hex'), key: randomUUID() })],
        ['expired timestamp', await post('confirm', ['s', 'b', {}], { now: Date.now() - 10 * 60_000, key: randomUUID() })],
        ['other caller', await post('confirm', ['s', 'b', {}], { caller: 'provider', key: randomUUID() })],
      ] as const;
      for (const [name, r] of cases) expect([name, [401, 403].includes(r.status)]).toEqual([name, true]);
    });

    it('every exposed command requires its business key: missing key is 400; the same key replays the first answer; a different key reaches the owner', async () => {
      for (const m of SIX) expect([m, (await post(m, ['sub_port_none', 'bk_none', {}])).status]).toEqual([m, 400]);
      const k = randomUUID();
      const first = await post('release', ['sub_port_none', 'bk_port_none'], { key: k });
      expect([401, 403]).not.toContain(first.status);
      const again = await post('release', ['sub_port_none', 'bk_port_none'], { key: k });
      expect(again.status).toBe(first.status);
      expect(again.body).toEqual(first.body);
      if (first.status === 200) expect(again.headers['x-idempotent-replay']).toBe('true');
      const other = await post('release', ['sub_port_none', 'bk_port_none'], { key: randomUUID() });
      expect(other.headers['x-idempotent-replay']).toBeUndefined(); // a new logical call reaches the owner again
      expect(other.status).toBe(first.status);
    });
  });

  it('is invisible (404 PORT_NOT_SERVED) while its SERVE flag is off', async () => {
    // a second app with the flag off would need a second boot; the flag is read when handlers register, so assert the documented default instead
    expect(process.env.SEPARATION_PORT_OWNER_WRITE_PROVIDER_SERVE).toBeUndefined();
    const raw = JSON.stringify({ delegate: 'x', op: 'create', args: {} });
    const path = `${PORT_PATH_PREFIX}/owner-write-provider/accessWrite`;
    const s = signPortRequest({ caller: 'marketplace', secret: SECRET, method: 'POST', path, body: raw, idempotencyKey: randomUUID() });
    const r = await request(c.app.getHttpServer()).post(path).set({ ...s.headers, 'content-type': 'application/json' }).send(raw);
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('PORT_NOT_SERVED');
  });
});
