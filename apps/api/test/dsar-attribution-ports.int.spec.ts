import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { createCtx, TestCtx } from './harness';
import { PORT_PATH_PREFIX } from '@kiorly/platform/service-ports/service-ports-public';
import { signPortRequest } from '@kiorly/platform/service-ports/port-signing';

/** Provider half of two marketplace defects found in the two-service job: DSAR export/deletion (patientData handle) and the keyed attribution correction (booking handle). */
const SECRET = randomBytes(24).toString('hex');
const PORT = 'service-handle-provider';

describe('provider handles: patientData and applyAttributionCorrection (callee side)', () => {
  let c: TestCtx;
  beforeAll(async () => {
    process.env.SEPARATION_PORT_SERVICE_HANDLE_PROVIDER_SERVE = 'true';
    process.env.SEPARATION_PORT_SECRET = SECRET;
    c = await createCtx();
    await c.prisma.bookingIntent.create({ data: { id: 'bk_dsar_1', sub: 'sub_dsar', providerId: 'p', clinicId: 'cl', clinicianId: 'dr', tenantId: 't', typeId: 'ty', startsAt: new Date(), endsAt: new Date(), status: 'CONFIRMED' } as never });
  });
  afterAll(async () => { await c.close(); delete process.env.SEPARATION_PORT_SERVICE_HANDLE_PROVIDER_SERVE; delete process.env.SEPARATION_PORT_SECRET; });

  const call = (op: 'read' | 'command', body: Record<string, unknown>, key?: string) => {
    const raw = JSON.stringify(body);
    const path = `${PORT_PATH_PREFIX}/${PORT}/${op}`;
    const s = signPortRequest({ caller: 'marketplace', secret: SECRET, method: 'POST', path, body: raw, idempotencyKey: key });
    return request(c.app.getHttpServer()).post(path).set({ ...s.headers, 'content-type': 'application/json' }).send(raw);
  };

  it('exportFor returns the patient bookings the provider holds (GDPR completeness)', async () => {
    const r = await call('read', { key: 'patientData', method: 'exportFor', args: ['sub_dsar'] });
    expect(r.status).toBe(200);
    expect(r.body.result.bookings.map((b: { id: string }) => b.id)).toEqual(['bk_dsar_1']);
  });

  it('anonymizeFor is a keyed command: it needs a key and removes the subject from the provider rows', async () => {
    expect((await call('command', { key: 'patientData', method: 'anonymizeFor', args: ['sub_dsar', 'req-1'] })).status).toBeGreaterThanOrEqual(400);
    const r = await call('command', { key: 'patientData', method: 'anonymizeFor', args: ['sub_dsar', 'req-1'] }, 'dsar-anon:req-1');
    expect(r.status).toBe(200);
    expect(await c.prisma.bookingIntent.count({ where: { sub: 'sub_dsar' } })).toBe(0);
    const again = await call('command', { key: 'patientData', method: 'anonymizeFor', args: ['sub_dsar', 'req-1'] }, 'dsar-anon:req-1');
    expect(again.status).toBe(200); // replay
  });

  it('applyAttributionCorrection locks and updates the row inside the provider, and a replay is harmless', async () => {
    const key = 'attr-correct:dec-1';
    const body = { key: 'booking', method: 'applyAttributionCorrection', args: ['bk_dsar_1', 'MARKETPLACE', 'dec-1'] };
    const r = await call('command', body, key);
    expect(r.status).toBe(200);
    expect(r.body.result).toEqual({ updated: true });
    expect(await c.prisma.bookingIntent.findFirst({ where: { id: 'bk_dsar_1' }, select: { acquisitionOrigin: true, attributionDecisionId: true } })).toEqual({ acquisitionOrigin: 'MARKETPLACE', attributionDecisionId: 'dec-1' });
    expect((await call('command', body, key)).status).toBe(200);
    const missing = await call('command', { ...body, args: ['nope', 'MARKETPLACE', 'dec-2'] }, 'attr-correct:dec-2');
    expect(missing.body.result).toEqual({ updated: false });
  });
});
