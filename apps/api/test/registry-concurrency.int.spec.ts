import { createCtx, TestCtx } from './harness';
import { ProviderRegistryService } from '../src/provider-registry/provider-registry.service';

/** (C) Identical registry creates race: the unique key (market, licenceAuthority, licenceNumber) lives in the provider database, so exactly one create wins and the rest are PRACTITIONER_ALREADY_REGISTERED (409). */
describe('provider registry: concurrent identical creates', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  const input = { market: 'EG', nameEn: 'Dr Race', nameAr: 'د. سباق', licenceAuthority: 'EMA', licenceNumber: 'RACE-001', profession: 'SURGEON', specialty: 'GENERAL_SURGERY' } as never;
  it('8 concurrent identical registerPractitioner calls: 1 created, 7 conflicts', async () => {
    const svc = c.get(ProviderRegistryService);
    const u = { sub: 'adm_race', roles: ['super_admin'] } as never;
    const out = await Promise.allSettled(Array.from({ length: 8 }, () => svc.registerPractitioner(u, input)));
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const rej = out.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];
    expect(rej).toHaveLength(7);
    for (const r of rej) expect(r.reason).toMatchObject({ status: 409 });
    expect(await c.prisma.registryPractitioner.count({ where: { licenceNumber: 'RACE-001' } })).toBe(1);
  });
});
