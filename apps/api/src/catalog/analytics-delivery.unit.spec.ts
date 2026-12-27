import { Prisma } from '@kiorly/prisma-client';
import { ANALYTICS_EVENT_NAMES, ANALYTICS_EVENT_TYPE, validateEvent } from '@kiorly/contracts';
import { OutboxService } from '@kiorly/platform/outbox/outbox.service';
import { PortError } from '@kiorly/platform/service-ports/port-contract';
import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { CatalogService } from './catalog.service';
import { AnalyticsDeliveryService } from './analytics-delivery.service';
import { BRIDGED_HANDLES } from '../marketplace-bridge/marketplace-handles';

/**
 * W418, analytics.event.v1 write half, provider side: CatalogService.track -> outbox row -> relay handler -> marketplace `analyticsRecorder` handle (signed port).
 * The REAL OutboxService relay runs against an in-memory outbox table; the marketplace is a double with the owner's rule (one stored row per eventKey).
 * Seeded synthetic data only.
 */
type Row = { id: string; type: string; aggregateType: string; aggregateId: string; target: string; payload: any; dedupeKey?: string; status: string; attempts: number; nextAttemptAt: Date; lastError: string | null; createdAt: Date; sentAt?: Date };
function outboxDb() {
  const rows: Row[] = []; let n = 0;
  const prisma = { outboxEvent: {
    create: async ({ data }: { data: any }) => {
      if (data.dedupeKey && rows.some((r) => r.dedupeKey === data.dedupeKey)) throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
      const r: Row = { id: `o${++n}`, status: 'PENDING', attempts: 0, nextAttemptAt: new Date(0), lastError: null, createdAt: new Date(n), ...data }; rows.push(r); return r;
    },
    // platform 0.16.1 enqueues a deduped row with createMany(skipDuplicates) and reads it back with findUnique (no aborted transaction on a duplicate key)
    createMany: async ({ data, skipDuplicates }: { data: any[]; skipDuplicates?: boolean }) => {
      let count = 0;
      for (const d of data) {
        if (d.dedupeKey && rows.some((r) => r.dedupeKey === d.dedupeKey)) { if (skipDuplicates) continue; throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }); }
        rows.push({ id: `o${++n}`, status: 'PENDING', attempts: 0, nextAttemptAt: new Date(0), lastError: null, createdAt: new Date(n), ...d }); count++;
      }
      return { count };
    },
    findUnique: async ({ where }: any) => rows.find((r) => r.dedupeKey === where.dedupeKey) ?? null,
    // platform 0.17.1: a relay claims only the types it has a handler for (where.type.in), like the real table
    findMany: async ({ where, take }: any) => rows.filter((r) => where.status.in.includes(r.status) && r.nextAttemptAt <= where.nextAttemptAt.lte && (!where.type || where.type.in.includes(r.type))).slice(0, take),
    update: async ({ where: { id }, data }: any) => Object.assign(rows.find((r) => r.id === id)!, data),
  } };
  return { rows, prisma };
}
/** The marketplace owner's rule: one stored row per eventKey; replays answer DUPLICATE. `fail` makes the call fail the way the signed port reports it. */
function marketplace(fail?: () => Error | undefined) {
  const stored = new Map<string, any>(); const calls: any[] = [];
  const record = jest.fn(async (e: any) => { calls.push(e); const f = fail?.(); if (f) throw f; if (stored.has(e.eventKey)) return { outcome: 'DUPLICATE' }; stored.set(e.eventKey, e); return { outcome: 'RECORDED' }; });
  return { stored, calls, record };
}
function rig(fail?: () => Error | undefined) {
  const db = outboxDb(); const mp = marketplace(fail);
  const outbox = new OutboxService(db.prisma as never);
  const delivery = new AnalyticsDeliveryService(outbox, { record: mp.record } as never); delivery.onModuleInit();
  const catalog: any = Object.create(CatalogService.prototype); catalog.outbox = outbox; catalog.prisma = db.prisma;
  /** one relay pass at a time later than every backoff */
  const tick = async () => { for (const r of db.rows) r.nextAttemptAt = new Date(0); return outbox.processBatch(50); };
  return { ...db, mp, outbox, delivery, catalog, tick };
}
const track = (c: any, action = 'booking_confirmed', d: Record<string, unknown> = {}) => c.track(action, { actionId: 'synthetic-booking-0001', market: 'EG', providerId: 'prv_synthetic01', careType: 'DOCTORS', serviceLocation: 'IN_CLINIC', district: 'maadi', ...d });

describe('analytics delivery: provider outbox row to the marketplace recorder', () => {
  it('a tracked action is delivered once through the relay and the row is SENT', async () => {
    const r = rig();
    await track(r.catalog);
    expect(r.rows).toHaveLength(1); expect(r.rows[0].type).toBe(ANALYTICS_EVENT_TYPE);
    expect(await r.tick()).toMatchObject({ sent: 1, failed: 0, dead: 0 });
    expect(r.mp.record).toHaveBeenCalledTimes(1);
    expect(r.rows[0].status).toBe('SENT');
    expect(r.mp.stored.size).toBe(1);
    expect([...r.mp.stored.values()][0]).toMatchObject({ action: 'booking_confirmed', market: 'EG', careType: 'DOCTORS', serviceLocation: 'IN_CLINIC', district: 'maadi' });
  });

  it('duplicate delivery counts once: the same action tracked twice writes one outbox row, and a replayed row sends the same key so the owner keeps one', async () => {
    const r = rig();
    await track(r.catalog); await track(r.catalog); // same actionId: the outbox dedupeKey keeps one row
    expect(r.rows).toHaveLength(1);
    await r.tick();
    r.rows[0].status = 'PENDING'; r.rows[0].attempts = 0; // an operator replays the row after the fact
    await r.tick();
    expect(r.mp.record).toHaveBeenCalledTimes(2);
    expect(new Set(r.mp.calls.map((c) => c.eventKey)).size).toBe(1);
    expect(r.mp.stored.size).toBe(1);
  });

  it('out of order: rows of different actions delivered in any order store the same set', async () => {
    const orders = [['a', 'b', 'c'], ['c', 'b', 'a'], ['b', 'c', 'a']];
    const results = new Set<string>();
    for (const order of orders) {
      const r = rig();
      for (const id of order) await track(r.catalog, id === 'b' ? 'no_show' : 'booking_confirmed', { actionId: `synthetic-${id}` });
      await r.tick();
      results.add(JSON.stringify([...r.mp.stored.keys()].sort()));
    }
    expect(results.size).toBe(1);
  });

  it('marketplace unreachable (typed 503): the row stays FAILED with a backoff, nothing is lost, and the next pass after recovery sends it', async () => {
    let down = true; const r = rig(() => (down ? new PortError(503, 'PORT_NETWORK') : undefined));
    await track(r.catalog);
    expect(await r.tick()).toMatchObject({ sent: 0, failed: 1, dead: 0 });
    expect(r.rows[0]).toMatchObject({ status: 'FAILED', attempts: 1 }); expect(r.rows[0].nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(r.mp.stored.size).toBe(0);
    down = false;
    expect(await r.tick()).toMatchObject({ sent: 1 });
    expect(r.rows[0].status).toBe('SENT'); expect(r.mp.stored.size).toBe(1);
  });

  it('a failure that never recovers dead-letters after 8 attempts (visible to ops, replayable), never SENT', async () => {
    const r = rig(() => new PortError(503, 'PORT_NETWORK'));
    await track(r.catalog);
    for (let i = 0; i < 8; i++) await r.tick();
    expect(r.rows[0]).toMatchObject({ status: 'DEAD', attempts: 8 });
    expect((await r.tick()).processed).toBe(0); // a DEAD row is not retried
  });

  it('signature failure at the marketplace (401) and tenant mismatch (409) are failures: the row is never SENT and ends DEAD, nothing is dropped silently', async () => {
    for (const err of [new PortError(401, 'PORT_SIGNATURE_INVALID'), new PortError(409, 'ANALYTICS_EVENT_TENANT_MISMATCH')]) {
      const r = rig(() => err); await track(r.catalog);
      for (let i = 0; i < 8; i++) await r.tick();
      expect(r.rows[0].status).toBe('DEAD'); expect(r.mp.stored.size).toBe(0); expect(r.rows[0].lastError).toBeTruthy();
    }
  });

  it('a poison payload never leaves the provider: the recorder is not called, the row dead-letters, and the error text does not repeat any value', async () => {
    const r = rig();
    const poison = [{ eventKey: 'booking_confirmed:synthetic-p1', action: 'booking_confirmed', market: 'EG', occurredAt: new Date().toISOString(), patientName: 'Synthetic Person' },
      { eventKey: 'x:synthetic-p2', action: 'patient_diagnosed', market: 'EG', occurredAt: new Date().toISOString() },
      { eventKey: 'booking_confirmed:synthetic-p3', action: 'booking_confirmed', market: 'EG', occurredAt: new Date().toISOString(), district: '12 Synthetic Street, Cairo' },
      { action: 'booking_confirmed', market: 'EG', occurredAt: new Date().toISOString() }, 'text', null];
    for (const [i, p] of poison.entries()) await r.outbox.enqueue(r.prisma as never, { type: ANALYTICS_EVENT_TYPE, aggregateType: 'AnalyticsEvent', aggregateId: `poison-${i}`, payload: p as never, dedupeKey: `poison-${i}` });
    for (let i = 0; i < 8; i++) await r.tick();
    expect(r.mp.record).not.toHaveBeenCalled();
    expect(r.rows.map((x) => x.status)).toEqual(poison.map(() => 'DEAD'));
    for (const x of r.rows) { expect(x.lastError).toContain('refused before delivery'); expect(x.lastError).not.toMatch(/Synthetic|Cairo|patient_diagnosed/); }
  });

  it('with no marketplace handle bound the row is retried (not dropped, not SENT)', async () => {
    const db = outboxDb(); const outbox = new OutboxService(db.prisma as never);
    const delivery = new AnalyticsDeliveryService(outbox, undefined); delivery.onModuleInit();
    const catalog: any = Object.create(CatalogService.prototype); catalog.outbox = outbox; catalog.prisma = db.prisma;
    await track(catalog);
    expect(await outbox.processBatch(10)).toMatchObject({ sent: 0, failed: 1 });
    expect(db.rows[0].lastError).toContain('analyticsRecorder handle unavailable');
  });

  it('registers exactly the analytics event type with the relay (without it the row would fail as "no handler")', () => {
    const register = jest.fn(); new AnalyticsDeliveryService({ register } as never, undefined).onModuleInit();
    expect(register).toHaveBeenCalledTimes(1); expect(register.mock.calls[0][0]).toBe('analytics.event.recorded.v1');
  });
});

describe('contract: what the provider emits against the closed analytics.event.recorded.v1 schema', () => {
  it('every action of the closed list is emitted as a payload the contract schema accepts, carrying only contract keys', async () => {
    expect(ANALYTICS_EVENT_NAMES).toHaveLength(11);
    for (const action of ANALYTICS_EVENT_NAMES) {
      const r = rig(); await track(r.catalog, action, { actionId: `synthetic-${action}`, code: 'SLOT_TAKEN', specialtyCode: 'cardiology' });
      const p = r.rows[0].payload;
      const v = validateEvent(ANALYTICS_EVENT_TYPE, { eventId: 'chk_1', type: ANALYTICS_EVENT_TYPE, aggregateType: 'AnalyticsEvent', aggregateId: p.eventKey, occurredAt: p.occurredAt, data: p });
      expect({ action, valid: v.valid }).toEqual({ action, valid: true });
      expect(Object.keys(p).every((k) => ['eventKey', 'action', 'market', 'occurredAt', 'specialtyCode', 'providerId', 'code', 'district', 'careType', 'serviceLocation'].includes(k))).toBe(true);
      expect(p.eventKey).toBe(`${action}:synthetic-${action}`);
    }
  });
  it('the delivered payload is exactly the stored outbox payload (nothing added, nothing dropped on the wire)', async () => {
    const r = rig(); await track(r.catalog); await r.tick();
    expect(r.mp.calls[0]).toEqual(r.rows[0].payload);
  });
});

describe('wiring', () => {
  it('the marketplace exposes analyticsRecorder as one strict command; no new stand-in bridge is added (an absent handle is retried by the relay)', () => {
    expect(SERVICE_HANDLE_EXPOSURE.analyticsRecorder).toMatchObject({ zone: 'MARKETPLACE', command: ['record'] });
    expect(typeof (SVC as Record<string, unknown>).analyticsRecorder).toBe('symbol');
    expect(Object.keys(BRIDGED_HANDLES)).not.toContain('analyticsRecorder');
  });
});
