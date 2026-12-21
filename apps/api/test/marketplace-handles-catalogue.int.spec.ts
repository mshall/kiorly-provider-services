import fs from 'node:fs';
import path from 'node:path';
import { SERVICE_HANDLE_EXPOSURE, MARKETPLACE_LOCAL_ONLY_HANDLES } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { BRIDGED_HANDLES } from '../src/marketplace-bridge/marketplace-handles';

describe('marketplace handles: completeness of the bridge', () => {
  it('every handle the provider bridge stands in for is exposed by the package catalogue or explicitly local-only', () => {
    for (const key of Object.keys(BRIDGED_HANDLES)) {
      const exposed = SERVICE_HANDLE_EXPOSURE[key]?.zone === 'MARKETPLACE';
      expect([key, exposed || MARKETPLACE_LOCAL_ONLY_HANDLES.includes(key)]).toEqual([key, true]);
    }
  });
});

describe('DEFECT-08: port-token stand-ins of the bridge', () => {
  it('every port token the bridge stands in for is exposed over the signed port, or proven local-only', () => {
    for (const key of ['versionedConfig', 'availabilityDecisions', 'recordsRelay', 'bookingGrowth', 'growthRevenue', 'sponsoredDiscount', 'sponsoredPay', 'rewards', 'corporateBenefit', 'paymentSignals', 'productGrowth', 'growthFacts', 'crossProductEvents']) expect([key, SERVICE_HANDLE_EXPOSURE[key]?.zone]).toEqual([key, 'MARKETPLACE']);
    expect(MARKETPLACE_LOCAL_ONLY_HANDLES).toContain('opsTrust');
  });

  it('OPS_TRUST is injected only by the ops control-centre controller, and the provider app does not load it', () => {
    const src = path.resolve(__dirname, '../src');
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'generated' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [path.join(d, e.name)] : []));
    const users = walk(src).filter((f) => !f.includes('marketplace-bridge') && /\bOPS_TRUST\b/.test(fs.readFileSync(f, 'utf8')));
    expect(users).toEqual([]);
    expect(fs.readFileSync(path.join(src, 'app.module.ts'), 'utf8')).not.toMatch(/\bOpsModule\b/);
  });

  it('the pay control-plane propose/approve routes have their engine commands exposed (createDraft, submit, approve, reject)', () => {
    expect([...SERVICE_HANDLE_EXPOSURE.versionedConfig.command]).toEqual(['createDraft', 'submit', 'approve', 'reject']);
  });
});

