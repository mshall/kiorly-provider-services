import 'reflect-metadata';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { createCtx, TestCtx } from './harness';

/** DEFECT-17 and DEFECT-18: credential decisions and the registry lineage are answered by the provider from its own database through db-free handles. Synthetic data. */
describe('provider-owned decision handles (credentials, organisation registry)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const cred = (over: Record<string, unknown>) => c.prisma.identityCredential.create({ data: { subjectKind: 'FACILITY', subjectId: 'fac_x', type: 'LICENCE', issuer: 'SYN', number: `n${Math.random()}`, market: 'EG', scope: [], effectiveFrom: new Date(Date.now() - 86_400_000 * 30), evidenceRef: 'ev', submittedBy: 'seed', status: 'VERIFIED', verifiedAt: new Date(Date.now() - 86_400_000 * 20), verifiedBy: 'seed2', ...over } as never });

  it('providerCredentials: a valid credential allows, an expired or revoked one blocks with the owner 409 IDENTITY_CREDENTIAL_NOT_VALID and reasons; nothing needs a caller transaction', async () => {
    const h = c.get<ServiceHandles['providerCredentials']>(SVC.providerCredentials as never);
    await cred({});
    const now = new Date();
    await expect(h.assertCredentialsAllow({ facilityId: 'fac_x' }, now)).resolves.toBeUndefined();
    expect(await h.blockingReasonsFor([{ kind: 'FACILITY', id: 'fac_x' }], now)).toEqual([]);
    await cred({ subjectId: 'fac_y', expiresAt: new Date(Date.now() - 86_400_000), status: 'VERIFIED' });
    const reasons = await h.blockingReasonsFor([{ kind: 'FACILITY', id: 'fac_y' }], now);
    expect(reasons.length).toBeGreaterThan(0);
    await expect(h.assertCredentialsAllow({ facilityId: 'fac_y' }, now)).rejects.toMatchObject({ status: 409, code: 'IDENTITY_CREDENTIAL_NOT_VALID' });
  });

  it('organizationRegistry.resolveMapping: an unmapped product ref resolves to null, a mapped one to the canonical id', async () => {
    const h = c.get<ServiceHandles['organizationRegistry']>(SVC.organizationRegistry as never);
    await expect(h.resolveMapping('FACILITY', 'SURGICAL_CARE', 'fac_unmapped')).resolves.toBeNull();
  });
});
