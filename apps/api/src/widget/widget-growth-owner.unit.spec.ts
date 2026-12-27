import { WidgetPolicyService, WIDGET_POLICY_DEFAULT } from './widget-policy.service';

describe('WidgetPolicyService via growthOwner (D09 wave 1)', () => {
  const answer = { version: 3, publishedAt: '2026-12-01T00:00:00.000Z', scope: 'MARKET', scopeId: 'EG', versionId: 'v1', policy: { maxOriginsPerOrg: 5 } };
  const mk = (impl: () => Promise<any>) => {
    const readers = { record: jest.fn(async () => {}) };
    const growthOwner = { widgetPolicy: jest.fn(impl), slugSnapshot: jest.fn() };
    const svc = new WidgetPolicyService({} as any, growthOwner as any, readers as any);
    return { svc, growthOwner, readers };
  };

  it('uses the owner answer and records the usage', async () => {
    const { svc, growthOwner, readers } = mk(async () => answer);
    const p = await svc.get();
    expect(p.maxOriginsPerOrg).toBe(5);
    expect(growthOwner.widgetPolicy).toHaveBeenCalledWith({ market: expect.any(String) });
    expect(readers.record).toHaveBeenCalledWith('widget-host', expect.objectContaining({ kind: 'WIDGET_POLICY', version: 3 }));
  });

  it('uses the neutral default when the owner answers null', async () => {
    const { svc } = mk(async () => null);
    expect(await svc.get()).toEqual(WIDGET_POLICY_DEFAULT);
  });

  it('is strict: an unreachable owner (503) rejects', async () => {
    const { svc } = mk(async () => { const e: any = new Error('MARKETPLACE_HANDLE_UNAVAILABLE'); e.status = 503; throw e; });
    await expect(svc.get()).rejects.toThrow(/MARKETPLACE_HANDLE_UNAVAILABLE|503/);
  });
});
