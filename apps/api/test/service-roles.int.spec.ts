import request from 'supertest';
import { createCtx, TestCtx } from './harness';

/**
 * Provider half of the former service-roles suite: the provider service boots alone from its own code and database, answers live and ready without the marketplace,
 * and reports its own role. (The marketplace half, including the dependency-only route blocking, lives in the marketplace repository.)
 */
describe('provider service entry point', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); }, 180_000);
  afterAll(async () => { await c?.close(); });

  it('boots alone and answers live and ready from its own database only', async () => {
    expect((await request(c.app.getHttpServer()).get('/api/v1/health/live')).status).toBe(200);
    const ready = await request(c.app.getHttpServer()).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
  });

  it('reports its role on /health/service without consulting the peer', async () => {
    const r = await request(c.app.getHttpServer()).get('/api/v1/health/service');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ service: 'provider', independentReadiness: true });
  });
});
