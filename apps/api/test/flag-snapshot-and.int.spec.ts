import { signSnapshot } from '@kiorly/contracts';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { FLAG_SNAPSHOT_CONSUMER } from '../src/provider-flag-snapshot/provider-flag-snapshot.module';
import type { FlagSnapshotConsumer } from '@kiorly/platform/flag-snapshot/flag-snapshot-public';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * AH-C2 F3 (W540): on the Provider's own database the operator's FlagValue OFF rows are not there, so an ordinary flag the operator switched OFF evaluated ON. With
 * KIORLY_FLAGS_SNAPSHOT_MODE=and the signed control-plane snapshot (the provider's own consumer, last-known-good semantics) can only restrict. The real app, the real consumer, a signed
 * snapshot served through a mocked fetch (no network), the real booking route.
 */
const SECRET = 'w540-flags-secret-not-real';
const KEY = 'kiorly.marketplace';
const ENV = { KIORLY_CONTROL_PLANE_URL: 'https://control-plane.invalid', KIORLY_FLAGS_SECRET: SECRET, KIORLY_FLAGS_PRODUCT: 'kiorly', KIORLY_FLAGS_CACHE_FILE: join(tmpdir(), `w540-flags-${process.pid}-${Date.now()}.json`) };

const flag = (key: string, off: boolean) => ({ key, class: 'Module', scopes: ['global', 'market', 'org'], dependsOn: [], launchLocked: false, gateSatisfied: true, values: off ? { global: 'OFF' as const } : {} });
function served(version: number, flags: Array<ReturnType<typeof flag>>) {
  const body = { product: 'kiorly', version, generatedAt: new Date().toISOString(), flags };
  return new Response(JSON.stringify({ ...body, signature: signSnapshot(SECRET, body as unknown as Record<string, unknown>) }), { status: 200 });
}

const realFetch = globalThis.fetch;
type Plane = Array<() => Response | Promise<Response>>;
function controlPlane(steps: Plane, tail?: () => Response | Promise<Response>) {
  return jest.spyOn(globalThis, 'fetch').mockImplementation(((u: any, i: any) => (String(u).startsWith(ENV.KIORLY_CONTROL_PLANE_URL) ? Promise.resolve((steps.shift() ?? tail ?? (() => new Response('{}', { status: 500 })))()) : realFetch(u, i))) as typeof fetch);
}

describe('operator OFF flags are enforced through the signed snapshot on the own database (F3)', () => {
  let c: TestCtx; let consumer: FlagSnapshotConsumer; let flags: FlagsService; let fetchSpy: jest.SpyInstance;
  const saved: Record<string, string | undefined> = {};
  const slot = futureSlot();
  beforeAll(async () => {
    for (const k of [...Object.keys(ENV), 'KIORLY_FLAGS_SNAPSHOT_MODE', 'KIORLY_FLAGS_SNAPSHOT_COLD_POLICY']) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    c = await createCtx(); consumer = c.get(FLAG_SNAPSHOT_CONSUMER as never) as FlagSnapshotConsumer; flags = c.get(FlagsService);
  });
  afterAll(async () => { await c.close(); fetchSpy?.mockRestore(); for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  beforeEach(async () => { await c.reset(); delete process.env.KIORLY_FLAGS_SNAPSHOT_MODE; delete process.env.KIORLY_FLAGS_SNAPSHOT_COLD_POLICY; fetchSpy?.mockRestore(); });
  const hold = async () => {
    const pid = await seedProvider(c, {}); c.kiorly.slots = [slot];
    const auth = await c.as('sub_f3');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    return c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot });
  };

  it('RED CASE (today, mode unset): an operator-OFF flag in the snapshot changes nothing, the flag is ON and the booking opens', async () => {
    fetchSpy = controlPlane([], () => served(1, [flag(KEY, true)]));
    expect(await consumer.refresh('manual')).toBe(true);
    expect(await flags.isEnabled(KEY, { market: 'EG' })).toBe(true);
    expect((await hold()).status).toBe(201);
  });

  it('mode and: the snapshot OFF closes the booking route (403 FEATURE_DISABLED) with no local FlagValue row; ON in the snapshot opens it again', async () => {
    process.env.KIORLY_FLAGS_SNAPSHOT_MODE = 'and';
    fetchSpy = controlPlane([], () => served(10, [flag(KEY, true)]));
    expect(await consumer.refresh('manual')).toBe(true);
    expect(await c.prisma.flagValue.count({ where: { flagKey: KEY } })).toBe(0);
    const closed = await hold();
    expect(closed.status).toBe(403);
    expect(closed.body.code).toBe('FEATURE_DISABLED');
    fetchSpy.mockRestore(); fetchSpy = controlPlane([], () => served(11, [flag(KEY, false)]));
    expect(await consumer.refresh('manual')).toBe(true);
    expect(await flags.isEnabled(KEY, { market: 'EG' })).toBe(true);
  });

  it('an unavailable control plane keeps the LAST KNOWN OFF (never defaults to ON)', async () => {
    process.env.KIORLY_FLAGS_SNAPSHOT_MODE = 'and';
    fetchSpy = controlPlane([() => served(20, [flag(KEY, true)])], () => { throw new Error('network down'); });
    expect(await consumer.refresh('manual')).toBe(true);
    expect(await consumer.refresh('manual')).toBe(false);
    expect(await flags.isEnabled(KEY, { market: 'EG' })).toBe(false);
  });

  it('a signature that does not verify is ignored: the last known snapshot stays (an attacker cannot lift an OFF)', async () => {
    process.env.KIORLY_FLAGS_SNAPSHOT_MODE = 'and';
    fetchSpy = controlPlane([() => served(30, [flag(KEY, true)])]);
    expect(await consumer.refresh('manual')).toBe(true);
    const forged = { product: 'kiorly', version: 31, generatedAt: new Date().toISOString(), flags: [flag(KEY, false)], signature: 'forged' };
    fetchSpy.mockRestore(); fetchSpy = controlPlane([], () => new Response(JSON.stringify(forged), { status: 200 }));
    expect(await consumer.refresh('manual')).toBe(false);
    expect(await flags.isEnabled(KEY, { market: 'EG' })).toBe(false);
  });
});
