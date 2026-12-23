import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createCtx, TestCtx } from './harness';
import { PORT_PATH_PREFIX } from '@kiorly/platform/service-ports/service-ports-public';
import { signPortRequest } from '@kiorly/platform/service-ports/port-signing';
import { encodeWire, decodeWire } from '@kiorly/platform/service-ports/port-wire-codec';

/**
 * Callee side of the BookingIntent token ports (owner-booking-intent-reads, owner-booking-intent-tx) over the signed HTTP boundary.
 * Both are served only when their own SERVE flag is on (default OFF). The caller transaction never crosses: the owner runs the statement in its own client.
 */
const SECRET = randomBytes(24).toString('hex');

describe('BookingIntent token ports over signed ports (callee side)', () => {
  let c: TestCtx;
  beforeAll(async () => {
    process.env.SEPARATION_PORT_OWNER_BOOKING_INTENT_READS_SERVE = 'true';
    process.env.SEPARATION_PORT_OWNER_BOOKING_INTENT_TX_SERVE = 'true';
    process.env.SEPARATION_PORT_SECRET = SECRET;
    c = await createCtx();
  });
  afterAll(async () => {
    await c.close();
    for (const k of ['SEPARATION_PORT_OWNER_BOOKING_INTENT_READS_SERVE', 'SEPARATION_PORT_OWNER_BOOKING_INTENT_TX_SERVE', 'SEPARATION_PORT_SECRET']) delete process.env[k];
  });

  const call = (port: string, op: string, body: Record<string, unknown>, key?: string) => {
    const raw = JSON.stringify(body);
    const path = `${PORT_PATH_PREFIX}/${port}/${op}`;
    const s = signPortRequest({ caller: 'marketplace', secret: SECRET, method: 'POST', path, body: raw, idempotencyKey: key });
    return request(c.app.getHttpServer()).post(path).set({ ...s.headers, 'content-type': 'application/json' }).send(raw);
  };

  it('the read view answers the READ_OPS of BookingIntent from the provider\'s own table', async () => {
    const n = await call('owner-booking-intent-reads', 'count', { args: encodeWire({ where: { sub: 'nobody_port' } }) });
    expect(n.status).toBe(200);
    expect(decodeWire(n.body.result)).toBe(0);
    const rows = await call('owner-booking-intent-reads', 'findMany', { args: encodeWire({ where: { sub: 'nobody_port' }, take: 5 }) });
    expect(rows.status).toBe(200);
    expect(decodeWire(rows.body.result)).toEqual([]);
  });

  it('a write operation is not on the read port', async () => {
    expect((await call('owner-booking-intent-reads', 'updateMany', { args: encodeWire({}) })).status).toBeGreaterThanOrEqual(400);
  });

  it('the tx port counts committed state and updateMany needs an idempotency key and runs in the owner\'s own client', async () => {
    const cnt = await call('owner-booking-intent-tx', 'count', { args: encodeWire({ where: { sub: 'nobody_port' } }) });
    expect(cnt.status).toBe(200);
    expect(decodeWire(cnt.body.result)).toBe(0);
    const args = encodeWire({ where: { sub: 'nobody_port' }, data: { status: 'CANCELLED' } });
    expect((await call('owner-booking-intent-tx', 'updateMany', { args })).status).toBe(400);
    const key = randomUUID();
    const first = await call('owner-booking-intent-tx', 'updateMany', { args }, key);
    expect(first.status).toBe(200);
    expect(decodeWire(first.body.result)).toEqual({ count: 0 });
    const again = await call('owner-booking-intent-tx', 'updateMany', { args }, key);
    expect(again.status).toBe(200);
  });
});
