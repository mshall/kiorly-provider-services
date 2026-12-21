import { canPublish, isOps } from './plan-price-proposals.service';

describe('plan price proposals: who reads/proposes and who publishes', () => {
  it('super admins of every kind read and propose; the Marketplace super and finance do not', () => {
    for (const r of ['platform_owner', 'super_admin', 'business_super_admin', 'ops_admin', 'kiorly_ops', 'kiorly_admin', 'marketing', 'kiorly_marketing']) expect({ r, ok: isOps({ roles: [r] }) }).toEqual({ r, ok: true });
    for (const r of ['marketplace_super_admin', 'finance', 'support', 'kiorly_finance', 'patient']) expect({ r, ok: isOps({ roles: [r] }) }).toEqual({ r, ok: false });
  });

  it('publishing stays super_admin or the explicit pricing_publisher', () => {
    for (const r of ['super_admin', 'platform_owner', 'pricing_publisher']) expect(canPublish({ roles: [r] })).toBe(true);
    for (const r of ['business_super_admin', 'ops_admin', 'marketing']) expect(canPublish({ roles: [r] })).toBe(false);
  });
});
