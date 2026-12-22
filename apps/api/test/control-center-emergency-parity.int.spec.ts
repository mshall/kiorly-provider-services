import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTROL_CENTER_EMERGENCY_GATES } from '@kiorly/platform/ops/ops-public';
import { CONTROL_CENTER_CAPABILITY_ENV } from '@kiorly/platform/ops/control-center-enablement';
import { createCtx, TestCtx } from './harness';
import { stepUp } from './pay-orchestration-fixtures';

/**
 * Emergency-freeze parity (CC-SUP-007 / R-13). The marketplace refuses a gated Control Center route with 403 FEATURE_DISABLED when its CONTROL_CENTER_*_ENABLED switch is off.
 * The same inventory (CONTROL_CENTER_EMERGENCY_GATES, one list for both services) is checked here for EVERY gated route this service serves, derived from the committed OpenAPI
 * document (no hand list): switch off => 403 FEATURE_DISABLED with the switch named and nothing written; switch on => the route is reached (not refused by the freeze).
 */
const doc = JSON.parse(readFileSync(join(__dirname, '..', 'openapi', 'kiorly-provider.v1.openapi.json'), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const toDocPath = (p: string) => `/api/v1/${p.replace(/:([A-Za-z]+)/g, '{$1}')}`;
const served = CONTROL_CENTER_EMERGENCY_GATES.filter((g) => { const [m, p] = g.route.split(' '); return !!doc.paths[toDocPath(p)]?.[m.toLowerCase()]; });
const concrete = (p: string) => `/api/v1/${p.replace(/:[A-Za-z]+/g, 'x1')}`;

describe('emergency freeze applies to every gated route this service serves', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  afterEach(() => { for (const k of Object.values(CONTROL_CENTER_CAPABILITY_ENV)) delete process.env[k]; });

  it('the served set is derived from the inventory and includes the money routes', () => {
    const keys = served.map((g) => g.route);
    expect(keys).toEqual(expect.arrayContaining(['POST admin/payments/refund', 'POST admin/payouts/run', 'POST admin/payments/:paymentId/review/refund', 'POST admin/payments/:paymentId/review/release']));
    console.log(`emergency parity: ${served.length} of ${CONTROL_CENTER_EMERGENCY_GATES.length} gated routes are served here`);
  });

  it.each(served.map((g) => [g.route, g] as const))('%s: switch OFF => 403 FEATURE_DISABLED, nothing written; ON => reached', async (_r, g) => {
    const [method, path] = g.route.split(' ');
    const ops = await stepUp(c, 'sub_ops', ['super_admin', 'ops_admin']);
    const call = () => (c.http() as any)[method.toLowerCase()](concrete(path)).set(ops).send({});
    const key = CONTROL_CENTER_CAPABILITY_ENV[g.capability];
    const written = () => c.prisma.auditLog.count({ where: { action: { notIn: ['internal.emergency_gate_refused', 'internal.break_glass_used'] } } });
    process.env[key] = 'false';
    const before = await written();
    const off = await call();
    expect({ route: g.route, status: off.status, code: off.body?.code, key: off.body?.key }).toEqual({ route: g.route, status: 403, code: 'FEATURE_DISABLED', key });
    expect(await written()).toBe(before);
    delete process.env[key];
    const on = await call();
    expect({ route: g.route, refusedByFreeze: on.status === 403 && on.body?.code === 'FEATURE_DISABLED' && on.body?.capability === g.capability }).toEqual({ route: g.route, refusedByFreeze: false });
  });
});
