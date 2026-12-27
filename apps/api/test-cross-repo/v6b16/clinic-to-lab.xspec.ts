/**
 * V6 B16 (acceptance A11): a Clinic lab order reaches a Lab through Kiorly Passport and the status and result come back.
 * Three REAL applications, each on its own database, talking only over their signed HTTP routes: Kiorly Clinic (child process), Passport provider service (this
 * process), Kiorly Lab (child process). Doubles, stated: the marketplace-owned services of Passport (records vault, availability, access reads), the payment
 * provider (fake checkout), the patient link row (created directly). Synthetic data only. See README.md.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHarness, type BaseCtx } from '@kiorly/platform/test-kit';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { AVAILABILITY_DECISIONS } from '@kiorly/platform/common/ports/availability.port';
import { RECORDS_RELAY } from '@kiorly/platform/common/ports/records-relay.port';
import { MARKETPLACE_OWNED_ACCESS, MARKETPLACE_OWNED_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { PASSPORT_MAPR_READER } from '@kiorly/platform/ops/control-center-seat-assignment-passport';
import { FakePassportMaprReader } from '@kiorly/platform/test-kit/fake-passport-mapr-reader';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { fakeMarketplaceAccess, fakeMarketplaceAvailability, fakeMarketplaceReads, fakeMarketplaceRecordsRelay } from '../../test/fake-marketplace';

const PASSPORT_PORT = Number(process.env.B16_PASSPORT_PORT ?? 47611);
const CLINIC_PORT = Number(process.env.B16_CLINIC_PORT ?? 47612);

type Agent = { proc: ChildProcess; call<T = any>(cmd: string, args?: object): Promise<T>; log: string[] };
async function startAgent(file: string, cwd: string, env: Record<string, string>, nodeArgs: string[] = []): Promise<Agent> {
  const log: string[] = [];
  const proc = spawn(process.execPath, [...nodeArgs, join(__dirname, file)], { cwd, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, NODE_ENV: 'test', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise<number>((resolve, reject) => {
    const seen = (d: Buffer) => { log.push(String(d)); if (log.length > 400) log.shift(); const m = /AGENT_READY (\d+)/.exec(String(d)); if (m) resolve(Number(m[1])); };
    proc.stdout!.on('data', seen); proc.stderr!.on('data', seen);
    proc.on('exit', (code) => reject(new Error(`${file} exited ${code}\n${log.join('').slice(-4000)}`)));
  });
  return {
    proc, log,
    async call(cmd, args) {
      const r = await fetch(`http://127.0.0.1:${port}`, { method: 'POST', body: JSON.stringify({ cmd, args }) });
      const body = await r.json() as any;
      if (!r.ok) throw Object.assign(new Error(`${file} ${cmd}: ${body.status ?? r.status} ${body.response?.errorCode ?? body.response?.code ?? body.message}`), { status: body.status, code: body.response?.errorCode ?? body.response?.code });
      return body;
    },
  };
}

describe('V6 B16: Clinic -> Passport -> Lab -> Passport -> Clinic (real applications)', () => {
  let c: BaseCtx; let clinic: Agent; let lab: Agent; let L: any; let admin: { Authorization: string };

  beforeAll(async () => {
    const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} is required (see run.sh)`); return v; };
    const passportUrl = `http://127.0.0.1:${PASSPORT_PORT}`;
    lab = await startAgent('lab-agent.cjs', env('B16_LAB_API'), {
      B16_LAB_API: env('B16_LAB_API'), DATABASE_URL: env('B16_LAB_DATABASE_URL'), TEST_DATABASE_URL: env('B16_LAB_DATABASE_URL'), ENV_TAG: 'test', KIORLY_ENV: 'test', KIORLY_MODE: 'real', SWC_NODE_PROJECT: join(env('B16_LAB_API'), 'tsconfig.json'),
    }, ['--require', join(env('B16_LAB_API'), '../../node_modules/@swc-node/register')]);
    L = await lab.call('setup', { passportUrl });
    clinic = await startAgent('clinic-agent.cjs', env('B16_CLINIC_API'), {
      B16_CLINIC_API: env('B16_CLINIC_API'), B16_CLINIC_PORT: String(CLINIC_PORT), DATABASE_URL: env('B16_CLINIC_DATABASE_URL'), ENV_TAG: 'test', KIORLY_ENV: 'test',
      JWT_SECRET: 'dev-only-change-in-production-min-32-chars-please', KIORLY_OUTBOX_WEBHOOK_URL: `${passportUrl}/api/v1/webhooks/kiorly`, KIORLY_OUTBOX_WEBHOOK_SECRET: 'kx_dev_webhook_secret',
    });
    const client = await clinic.call('client');
    Object.assign(process.env, {
      KIORLY_BASE_URL: `http://127.0.0.1:${CLINIC_PORT}/marketplace/v1`, KIORLY_CLIENT_KEY: client.clientKey, KIORLY_CLIENT_SECRET: client.secret,
      KIORLY_LAB_BASE_URL: L.baseUrl, KIORLY_LAB_CLIENT_KEY: L.key, KIORLY_LAB_CLIENT_SECRET: L.secret, KIORLY_LAB_WEBHOOK_SECRET: L.webhookSecret, KIORLY_PHARMACY_BASE_URL: 'http://127.0.0.1:1',
      QUIET_HOURS_START: '0', QUIET_HOURS_END: '0',
    });
    c = await createHarness<object>(AppModule, {
      setupApp, before: () => ({}),
      overrides: (b) => b
        .overrideProvider(PASSPORT_MAPR_READER).useValue(new FakePassportMaprReader())
        .overrideProvider(SVC.availability).useValue(fakeMarketplaceAvailability)
        .overrideProvider(AVAILABILITY_DECISIONS).useValue(fakeMarketplaceAvailability)
        .overrideProvider(RECORDS_RELAY).useFactory({ factory: fakeMarketplaceRecordsRelay, inject: [PrismaService] })
        .overrideProvider(MARKETPLACE_OWNED_READS).useFactory({ factory: fakeMarketplaceReads, inject: [PrismaService] })
        .overrideProvider(MARKETPLACE_OWNED_ACCESS).useFactory({ factory: fakeMarketplaceAccess, inject: [PrismaService] }),
      after: async (app: INestApplication) => { await app.listen(PASSPORT_PORT, '127.0.0.1'); },
    });
    await c.reset();
    admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    // test-process fixture only: the existing harness convention for launch-locked flags; nothing outside this private database changes
    // kiorly.lab_orders depends on lab_bookings AND telemedicine in the flag catalogue, even for a Clinic-issued order
    for (const k of ['kiorly.lab_bookings', 'kiorly.telemedicine', 'kiorly.lab_orders', 'kiorly.diagnostic_wallet']) {
      await c.http().put(`/api/v1/admin/flags/${k}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    }
  });
  afterAll(async () => { await c?.close(); clinic?.proc.kill(); lab?.proc.kill(); });

  // ───────── helpers ─────────
  let seq = 0;
  /** A Clinic organisation, a consenting patient and (unless told otherwise) that patient's linked Passport account. */
  async function world(o: { consent?: boolean; link?: boolean; linkBranch?: 'same' | 'other' } = {}) {
    const tag = `w${++seq}`;
    const s = await clinic.call('seed', { tag });
    if (o.consent !== false) await clinic.call('consent', { tenantId: s.tenantId, patientId: s.patientId, granted: true });
    const sub = `sub_b16_${tag}`;
    const auth = await c.as(sub, { phone: `+20100000${String(1000 + seq)}` });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: `Synthetic ${tag}` }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true }).expect(200);
    if (o.link !== false) await c.prisma.kiorlyPatientLink.create({ data: { sub, clinicId: o.linkBranch === 'other' ? s.otherClinicId : s.clinicId, kiorlyPatientId: s.patientId, evidence: 'PHONE' } });
    return { ...s, sub, auth };
  }
  type World = Awaited<ReturnType<typeof world>>;
  const issue = async (w: World) => {
    const { orderId } = await clinic.call('draft', { ...w, userId: w.doctorId });
    const r = await clinic.call('issue', { tenantId: w.tenantId, userId: w.doctorId, orderId });
    return { orderId, ...r };
  };
  const atPassport = (clinicOrderId: string) => c.prisma.labOrder.findMany({ where: { labOrderId: clinicOrderId } });
  const slot = async (auth: { Authorization: string }) => {
    const from = new Date(Date.now() + 26 * 3600_000).toISOString(); const to = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const r = await c.http().get('/api/v1/lab/slots').query({ labId: L.labId, collectionType: 'WALK_IN', from, to }).set(auth).expect(200);
    return { startsAt: r.body.slots[0].startsAt, endsAt: r.body.slots[0].endsAt };
  };
  const book = async (w: { auth: { Authorization: string } }, labOrderRowId: string, testCodes = ['CBC']) =>
    c.http().post('/api/v1/lab/bookings').set(w.auth).send({ labId: L.labId, testCodes, collectionType: 'WALK_IN', slot: await slot(w.auth), labOrderId: labOrderRowId });
  const pay = async (w: World, booking: any) => {
    await c.http().post(`/api/v1/pay/fake-checkout/${booking.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await c.get(OutboxService).processBatch();
    return c.prisma.labBooking.findUniqueOrThrow({ where: { id: booking.id } });
  };
  const labCounts = () => lab.call('counts', { orgId: L.orgId });

  // ───────── the chain ─────────
  let done: { w: World; orderId: string; partnerOrderId: string; bookingId: string };
  it('forward and back: the Clinic order reaches the chosen Lab through Passport, and status and released report link return to the ordering Clinic order', async () => {
    const w = await world();
    const { orderId } = await issue(w);
    expect(await atPassport(orderId)).toHaveLength(0);
    expect((await clinic.call('dispatch')).failed).toBe(0);
    const [po] = await atPassport(orderId);
    expect(po).toMatchObject({ sub: w.sub, clinicId: w.clinicId, issuerKind: 'KIORLY_CLINIC', status: 'ISSUED', version: 1 });
    expect((await labCounts()).orders).toBe(0); // never broadcast: the Lab holds nothing until the patient chooses it

    const b = await book(w, po!.id);
    expect(b.body).toMatchObject({ status: 'PENDING_PAYMENT' });
    const row = await pay(w, b.body);
    expect(row).toMatchObject({ status: 'SUBMITTED' });
    const atLab = await lab.call('order', { orgId: L.orgId, orderId: row.partnerOrderId });
    expect(atLab).toMatchObject({ source: 'KIORLY_BOOKING', tests: ['CBC'] });
    expect(atLab.electronicOrderId).toBeTruthy(); // the Lab verified the Clinic's envelope (digest, version, validity) and linked it
    expect(await lab.call('electronic', { orgId: L.orgId })).toContainEqual(expect.objectContaining({ labOrderId: orderId, version: 1 }));

    await lab.call('release', { orgId: L.orgId, orderId: row.partnerOrderId, channels: ['KIORLY_VAULT'] });
    await lab.call('dispatch');
    const back = await clinic.call('order', { orderId });
    expect(back).toMatchObject({ status: 'RESULTS_READY', labStatus: 'RELEASED', labOrderRef: row.partnerOrderId, clinicId: w.clinicId });
    expect(back.imports).toEqual([expect.objectContaining({ status: 'ACTIVE', reportVersion: 1, patientId: w.patientId, tenantId: w.tenantId })]);
    expect(back.imports[0].secureLink).toBeTruthy();
    expect((await c.prisma.labOrder.findUniqueOrThrow({ where: { id: po!.id } })).status).toBe('FULFILLED');
    done = { w, orderId, partnerOrderId: row.partnerOrderId!, bookingId: row.id };
  });

  // ───────── negative paths ─────────
  it('no consent: the Clinic refuses to issue and nothing leaves it', async () => {
    const w = await world({ consent: false });
    const { orderId } = await clinic.call('draft', { ...w, userId: w.doctorId });
    await expect(clinic.call('issue', { tenantId: w.tenantId, userId: w.doctorId, orderId })).rejects.toMatchObject({ code: 'LAB_ORDER_NO_CONSENT' });
    await clinic.call('dispatch');
    expect(await atPassport(orderId)).toHaveLength(0);
  });

  it('unverified practitioner: the Clinic refuses to issue', async () => {
    const w = await world();
    const { orderId } = await clinic.call('draft', { ...w, userId: w.unverifiedDoctorId });
    await expect(clinic.call('issue', { tenantId: w.tenantId, userId: w.unverifiedDoctorId, orderId })).rejects.toMatchObject({ status: 403 });
    await clinic.call('dispatch');
    expect(await atPassport(orderId)).toHaveLength(0);
  });

  it('consent withdrawn before delivery: the queued order is cancelled in the Clinic and never reaches Passport', async () => {
    const w = await world();
    const { orderId } = await issue(w);
    await clinic.call('consent', { tenantId: w.tenantId, patientId: w.patientId, granted: false });
    await clinic.call('dispatch');
    expect(await atPassport(orderId)).toHaveLength(0);
    expect(await clinic.call('outbox', { tenantId: w.tenantId })).toContainEqual(expect.objectContaining({ type: 'LabOrderIssued', status: 'CANCELLED' }));
  });

  it('consent withdrawn after delivery: the order can no longer be booked or sent to a Lab', async () => {
    const w = await world();
    const { orderId } = await issue(w);
    await clinic.call('dispatch');
    const [po] = await atPassport(orderId);
    expect(po!.status).toBe('ISSUED');
    await clinic.call('consent', { tenantId: w.tenantId, patientId: w.patientId, granted: false });
    await clinic.call('dispatch');
    const before = await labCounts();
    const b = await book(w, po!.id);
    expect({ status: b.status, code: b.body.code }).toEqual({ status: 409, code: 'LAB_ORDER_NOT_ACTIVE' });
    expect(await labCounts()).toEqual(before);
  });

  it('consent withdrawn after booking: the Lab that already holds the order is told and marks it cancelled', async () => {
    const w = await world();
    const { orderId } = await issue(w);
    await clinic.call('dispatch');
    const [po] = await atPassport(orderId);
    expect((await pay(w, (await book(w, po!.id)).body)).status).toBe('SUBMITTED');
    await clinic.call('consent', { tenantId: w.tenantId, patientId: w.patientId, granted: false });
    await clinic.call('dispatch');
    expect((await atPassport(orderId))[0]!.status).toBe('CANCELLED');
    expect(await lab.call('electronic', { orgId: L.orgId })).toContainEqual({ labOrderId: orderId, version: 1, status: 'CANCELLED' });
  });

  it('no relationship: an unlinked patient, and a link held only with another branch of the same organisation, store nothing at Passport', async () => {
    for (const o of [{ link: false }, { linkBranch: 'other' as const }]) {
      const w = await world(o);
      const { orderId } = await issue(w);
      await clinic.call('dispatch');
      expect(await atPassport(orderId)).toHaveLength(0);
    }
  });

  it('wrong tenant and wrong person: another organisation cannot issue or cancel the order, another patient cannot see or book it', async () => {
    const a = await world(); const other = await world();
    const { orderId } = await issue(a);
    await expect(clinic.call('issue', { tenantId: other.tenantId, userId: other.doctorId, orderId })).rejects.toMatchObject({ status: 404 });
    await expect(clinic.call('cancel', { tenantId: other.tenantId, userId: other.doctorId, orderId })).rejects.toMatchObject({ status: 404 });
    await clinic.call('dispatch');
    const [po] = await atPassport(orderId);
    const b = await book(other, po!.id);
    expect({ status: b.status, code: b.body.code }).toEqual({ status: 404, code: 'LAB_ORDER_NOT_FOUND' });
  });

  it('unordered or unpublished product: only the ordered tests can be booked, and a Lab that left the marketplace takes nothing', async () => {
    const w = await world();
    const { orderId } = await issue(w);
    await clinic.call('dispatch');
    const [po] = await atPassport(orderId);
    const extra = await book(w, po!.id, ['CBC', 'TSH']);
    expect({ status: extra.status, code: extra.body.code }).toEqual({ status: 422, code: 'ORDER_TESTS_MISMATCH' });
    const s = await slot(w.auth);
    const before = await labCounts();
    await lab.call('marketplace', { orgId: L.orgId, on: false });
    try {
      const r = await c.http().post('/api/v1/lab/bookings').set(w.auth).send({ labId: L.labId, testCodes: ['CBC'], collectionType: 'WALK_IN', slot: s, labOrderId: po!.id });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(await c.prisma.labBooking.count({ where: { sub: w.sub } })).toBe(0);
    } finally { await lab.call('marketplace', { orgId: L.orgId, on: true }); }
    expect(await labCounts()).toEqual(before);
  });

  it('cancelled at the Clinic: the cancellation reaches Passport and the order cannot be booked', async () => {
    const w = await world();
    const { orderId } = await issue(w);
    await clinic.call('dispatch');
    await clinic.call('cancel', { tenantId: w.tenantId, userId: w.doctorId, orderId });
    await clinic.call('dispatch');
    const [po] = await atPassport(orderId);
    expect(po!.status).toBe('CANCELLED');
    const b = await book(w, po!.id);
    expect({ status: b.status, code: b.body.code }).toEqual({ status: 409, code: 'LAB_ORDER_NOT_ACTIVE' });
  });

  it('duplicates and replays: one order at Passport, one booking, one Lab order, one result at the Clinic', async () => {
    const w = await world();
    const { orderId } = await issue(w);
    expect((await clinic.call('issue', { tenantId: w.tenantId, userId: w.doctorId, orderId })).alreadyIssued).toBe(true);
    await clinic.call('dispatch');
    expect((await clinic.call('redeliver', { tenantId: w.tenantId })).count).toBe(1);
    await clinic.call('dispatch');
    expect(await atPassport(orderId)).toHaveLength(1);
    const [po] = await atPassport(orderId);
    const first = await book(w, po!.id);
    const second = await book(w, po!.id);
    expect({ status: second.status, code: second.body.code }).toEqual({ status: 409, code: 'LAB_ORDER_ALREADY_BOOKED' });
    const before = await labCounts();
    const row = await pay(w, first.body);
    await c.get(OutboxService).processBatch();
    expect((await labCounts()).orders).toBe(before.orders + 1);

    // the finished chain of the first scenario: the Lab sends every event again
    const was = await clinic.call('order', { orderId: done.orderId });
    expect((await lab.call('redeliver', { orgId: L.orgId })).count).toBeGreaterThan(0);
    await lab.call('dispatch');
    expect(await clinic.call('order', { orderId: done.orderId })).toEqual(was);
    expect(row.status).toBe('SUBMITTED');
  });

  it('a Lab event signed with the wrong secret changes nothing', async () => {
    const was = await clinic.call('order', { orderId: done.orderId });
    const r = await request(`http://127.0.0.1:${PASSPORT_PORT}`).post('/api/v1/webhooks/lab').set({ 'content-type': 'application/json', 'x-kiorly-client-key': L.key, 'x-kiorly-timestamp': String(Math.floor(Date.now() / 1000)), 'x-kiorly-signature': 'sha256=00' }).send(JSON.stringify({ eventId: 'evt_forged', type: 'LabOrderStatusChanged', data: { orderId: done.partnerOrderId, sourceRef: done.bookingId, nextStatus: 'CANCELLED' } }));
    expect(r.status).toBe(401);
    expect(await clinic.call('order', { orderId: done.orderId })).toEqual(was);
  });
});
