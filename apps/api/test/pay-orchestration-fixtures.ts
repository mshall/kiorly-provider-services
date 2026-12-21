import type { TestCtx } from './harness';
import { productHeaders } from './harness';
import { PayControlPlaneService } from '@kiorly/platform/pay/orchestration/pay-control-plane.service';
import type { CapabilityLayers, PayControlPlaneDoc, ProviderAccount } from '@kiorly/platform/pay/orchestration/types';

/** Deterministic control-plane documents for the WS2 acceptance scenarios (synthetic data only; no real merchant, account or credential). */
export const ALL_SANDBOX: CapabilityLayers = { implemented: true, documented: true, countryAvailable: true, merchantEnabled: true, contractApproved: true, sandboxVerified: true, productionApproved: false, operational: true };
export const account = (id: string, providerId: string, o: Partial<ProviderAccount> = {}): ProviderAccount => ({
  id, providerId, legalEntityId: 'le_eg', environment: 'SIMULATED', lifecycle: 'ACTIVE', countries: ['EG'], currencies: ['EGP'], operatingModels: ['MARKETPLACE', 'STANDALONE', 'SAAS'], ownership: 'PLATFORM',
  secretRefs: { apiKey: `secret:/kiorly/test/${id.replace(/_/g, '-')}-api-key` }, capabilities: [{ capability: 'HOSTED_CHECKOUT', methods: ['card', 'wallet'], layers: { ...ALL_SANDBOX } }], ...o,
});
export function baseDoc(): PayControlPlaneDoc {
  return {
    schemaVersion: 1,
    legalEntities: [{ id: 'le_eg', name: 'Synthetic Egypt entity', country: 'EG' }],
    providers: [{ id: 'paymob', adapter: 'paymob', adapterVersion: '1.0.0', displayName: 'Paymob' }, { id: 'synth', adapter: 'synthetic', adapterVersion: '1.0.0', displayName: 'Synthetic' }],
    providerAccounts: [account('acct_paymob_eg', 'paymob', { priority: 1 }), account('acct_synth_eg', 'synth', { priority: 2 })],
    merchants: [
      { id: 'm_org1', tenantRef: 'org_1', product: 'kiorly-clinic', country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_paymob_eg', status: 'ACTIVE' }, { providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] },
    ],
    countryProfiles: [{ country: 'EG', currencies: ['EGP'], defaultCurrency: 'EGP', settlementCurrencies: ['EGP'], methods: ['card', 'wallet', 'cash_reference'], timeZone: 'Africa/Cairo', legalEntityIds: ['le_eg'], refundWindowDays: 180 }],
    routing: { label: 'eg-v1', defaultStrategy: 'PRIORITY', rules: [] },
    overrides: [], restrictions: [],
  };
}

/** Maker (super_a) proposes, checker (super_b) approves; effective now. Returns the version number in force. */
export async function activate(c: TestCtx, doc: PayControlPlaneDoc): Promise<number> {
  const cp = c.get(PayControlPlaneService);
  const row = await cp.propose({ sub: 'super_a', roles: ['super_admin'] }, doc, { reason: 'scenario configuration change' }).catch((e) => { throw new Error(`propose refused: ${JSON.stringify((e as { response?: unknown }).response ?? String(e))}`); });
  await cp.approve({ sub: 'super_b', roles: ['super_admin'] }, row.id);
  return (await cp.inForce()).version;
}

export const API = '/api/v1/kiorly-pay/v1';
let n = 0;
export function signed(c: TestCtx, product: string, method: 'GET' | 'POST', path: string, body?: unknown, idem?: string) {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  const h = productHeaders(product, path.split('?')[0], 'ff_dev_secret_change_me', method, raw);
  const r = method === 'GET' ? c.http().get(path).set(h) : c.http().post(path).set(h).set('content-type', 'application/json').set('idempotency-key', idem ?? `idem-${Date.now()}-${++n}`).send(raw);
  return r;
}

/** A token with a fresh MFA step-up (KA-10), for the routes marked @StepUp(). */
export async function stepUp(c: TestCtx, sub: string, roles: string[]) {
  return { Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` };
}
