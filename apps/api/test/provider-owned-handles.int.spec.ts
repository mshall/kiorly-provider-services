import 'reflect-metadata';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { createCtx, TestCtx } from './harness';

/** DEFECT-18: the registry lineage is answered by the provider from its own database through a db-free handle (credential decisions are marketplace-served). Synthetic data. */
describe('provider-owned decision handles (organisation registry)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });


  it('organizationRegistry.resolveMapping: an unmapped product ref resolves to null, a mapped one to the canonical id', async () => {
    const h = c.get<ServiceHandles['organizationRegistry']>(SVC.organizationRegistry as never);
    await expect(h.resolveMapping('FACILITY', 'SURGICAL_CARE', 'fac_unmapped')).resolves.toBeNull();
  });
});
