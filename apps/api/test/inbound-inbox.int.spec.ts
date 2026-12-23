import { createCtx, TestCtx } from './harness';
import { WebhooksService } from '@kiorly/platform/webhooks/webhooks.service';
import { ApiError } from '@kiorly/platform/common/errors';

/** G-P1-05: inbound webhooks under the shared @kiorly/engines inbox runner: attempts, dead letter, scoped and audited replay. */
describe('G-P1-05 inbound inbox, dead letters and controlled replay', () => {
  let c: TestCtx; let svc: WebhooksService; let route: jest.SpyInstance;
  beforeAll(async () => { c = await createCtx(); svc = c.get(WebhooksService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); process.env.KX_INBOUND_DLQ_ENABLED = 'true'; process.env.KX_INBOUND_MAX_ATTEMPTS = '3'; route = jest.spyOn(svc as any, 'route'); });
  afterEach(() => { route.mockRestore(); delete process.env.KX_INBOUND_DLQ_ENABLED; delete process.env.KX_INBOUND_MAX_ATTEMPTS; });

  const send = (eventId: string, data: Record<string, unknown> = { clinicianId: 'dr_1', secretValue: 'HB 9.1 g/dL' }) => c.webhook('SLOTS_CHANGED', data, { eventId, aggregateType: 'Clinic', aggregateId: 'dr_1' });
  const row = (eventId: string) => c.prisma.inboundEventInbox.findUnique({ where: { consumer_eventId: { consumer: WebhooksService.CONSUMER, eventId } } });

  it('flag OFF: a failure answers 500 and drops the receipt exactly as before; no inbox row', async () => {
    delete process.env.KX_INBOUND_DLQ_ENABLED;
    route.mockRejectedValueOnce(new Error('db down'));
    expect((await send('ev_off')).status).toBe(500);
    expect(await c.prisma.webhookReceipt.count()).toBe(0);
    expect(await c.prisma.inboundEventInbox.count()).toBe(0);
  });

  it('transient failures are counted across the sender\'s retries; a later success applies once', async () => {
    route.mockRejectedValueOnce(new Error('db down')).mockRejectedValueOnce(new Error('db down'));
    expect((await send('ev_t')).status).toBe(500);
    expect((await send('ev_t')).status).toBe(500);
    expect(await row('ev_t')).toMatchObject({ state: 'FAILED', attempts: 2 });
    const ok = await send('ev_t'); expect(ok.status).toBe(200); expect(ok.body.status).toBe('APPLIED');
    expect(await row('ev_t')).toMatchObject({ state: 'PROCESSED', attempts: 3 });
    expect((await send('ev_t')).body.status).toBe('DUPLICATE');
  });

  it('after the last attempt the event is dead-lettered (200 DEAD_LETTERED, the sender stops), audited, stored encrypted, listed without its envelope', async () => {
    route.mockRejectedValue(new Error('db down'));
    await send('ev_d'); await send('ev_d');
    const third = await send('ev_d'); expect(third.status).toBe(200); expect(third.body.status).toBe('DEAD_LETTERED');
    expect((await send('ev_d')).body.status).toBe('DUPLICATE');
    const r = await row('ev_d'); expect(r).toMatchObject({ state: 'DEAD', attempts: 3, orgId: 'kiorly' });
    expect(r!.payloadEnc).toMatch(/^v1\./); expect(r!.payloadEnc).not.toContain('HB 9.1');
    expect(await c.prisma.auditLog.count({ where: { action: 'webhook.dead_lettered', resourceId: 'ev_d' } })).toBe(1);
    const ops = await c.as('ops1', { roles: ['ops_admin'] });
    const list = await c.http().get('/api/v1/webhooks/inbox').set(ops).expect(200);
    expect(list.body).toEqual([expect.objectContaining({ eventId: 'ev_d', type: 'SLOTS_CHANGED', scope: 'kiorly', state: 'DEAD', attempts: 3 })]);
    expect(JSON.stringify(list.body)).not.toContain('HB 9.1');
    await c.http().get('/api/v1/webhooks/inbox').set(await c.as('p1')).expect(403);
  });

  it('a permanent (4xx) rejection is dead-lettered at once', async () => {
    route.mockRejectedValue(new ApiError(422, 'BAD_DATA', 'unprocessable'));
    expect((await send('ev_p')).body.status).toBe('DEAD_LETTERED');
    expect(await row('ev_p')).toMatchObject({ state: 'DEAD', attempts: 1 });
  });

  it('replay is scoped, super-admin only, needs a reason, is audited, and re-applies through the same route', async () => {
    route.mockRejectedValue(new Error('db down'));
    for (let i = 0; i < 3; i++) await send('ev_r');
    route.mockRestore(); route = jest.spyOn(svc as any, 'route');
    const sa = await c.as('sa1', { roles: ['super_admin'] }); const ops = await c.as('ops1', { roles: ['ops_admin'] });
    await c.http().post('/api/v1/webhooks/inbox/replay').set(ops).send({ scope: 'kiorly', eventIds: ['ev_r'], reason: 'clinic db restored' }).expect(403);
    await c.http().post('/api/v1/webhooks/inbox/replay').set(sa).send({ scope: 'kiorly', eventIds: ['ev_r'] }).expect(400);
    const wrong = await c.http().post('/api/v1/webhooks/inbox/replay').set(sa).send({ scope: 'pharmacy:reg_1', eventIds: ['ev_r'], reason: 'wrong scope test' }).expect(200);
    expect(wrong.body.reset).toBe(0); expect((await row('ev_r'))!.state).toBe('DEAD');
    const ok = await c.http().post('/api/v1/webhooks/inbox/replay').set(sa).send({ scope: 'kiorly', eventIds: ['ev_r'], reason: 'clinic db restored' }).expect(200);
    expect(ok.body).toMatchObject({ reset: 1, results: [{ eventId: 'ev_r', outcome: 'APPLIED' }] });
    expect((await row('ev_r'))!.state).toBe('PROCESSED');
    expect((await c.prisma.webhookReceipt.findUniqueOrThrow({ where: { eventId: 'ev_r' } })).status).toBe('PROCESSED');
    const audit = await c.prisma.auditLog.findMany({ where: { action: 'webhook.replay' } });
    expect(audit).toHaveLength(2); expect(audit.map((a) => a.actor)).toEqual(['sa1', 'sa1']);
    expect(JSON.stringify(audit.map((a) => a.metadata))).toContain('clinic db restored');
  });
});
