import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { createCtx, TestCtx } from './harness';
import { PortClients, PortRegistry, PORT_DEFS, PORT_NAMES, type PortName } from '@kiorly/platform/service-ports/service-ports-public';

/** The read-only handlers that ARE wired to real services, called over signed HTTP against the provider service (flags ON for this suite only). */
let c: TestCtx; let app: INestApplication; let clients: PortClients; let registry: PortRegistry;
beforeAll(async () => {
  c = await createCtx(); app = c.app; await app.listen(0);
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  Object.assign(process.env, { SEPARATION_PORT_SECRET: 'wired-test-pair-secret-0123456789abcdef', SEPARATION_PORT_CALLER: 'marketplace', SEPARATION_PEER_PROVIDER_URL: url, SEPARATION_PEER_SHARED_URL: url });
  for (const p of PORT_NAMES) { const n = p.toUpperCase().replace(/-/g, '_'); process.env[`SEPARATION_PORT_${n}_REMOTE`] = 'true'; process.env[`SEPARATION_PORT_${n}_SERVE`] = 'true'; }
  clients = app.get(PortClients); registry = app.get(PortRegistry);
}, 180_000);
afterAll(async () => { await c?.close(); for (const p of PORT_NAMES) { const n = p.toUpperCase().replace(/-/g, '_'); delete process.env[`SEPARATION_PORT_${n}_REMOTE`]; delete process.env[`SEPARATION_PORT_${n}_SERVE`]; } });

it('provider-directory.search answers through the signed port from the real catalogue service', async () => {
  const r = await clients.get('provider-directory').search({ q: 'dentist', pageSize: 5 });
  expect(r).toBeDefined(); expect(typeof r).toBe('object');
});
it('provider-directory.getProvider answers 404 PROVIDER_NOT_FOUND-style for an unknown id (definitive, not unavailable)', async () => {
  await expect(clients.get('provider-directory').getProvider({ id: 'prov_does_not_exist' })).rejects.toMatchObject({ status: 404 });
});
it('booking.statusByReference, patient-identity.resolveSubject and pay.intentForBooking answer for unknown references without error', async () => {
  expect(await clients.get('booking').statusByReference({ reference: 'kx_bk_none' })).toBeNull();
  expect(await clients.get('patient-identity').resolveSubject({ sub: 'sub_none' })).toEqual({ exists: false });
  expect(await clients.get('pay').intentForBooking({ bookingId: 'kx_bk_none' })).toBeNull();
});
it('patient-identity.consentCheck and guardianCheck answer fail-closed over the signed port for an unknown subject, purpose or dependant', async () => {
  expect(await clients.get('patient-identity').consentCheck({ sub: 'sub_none', purpose: 'REMINDERS' })).toEqual({ allowed: false });
  expect(await clients.get('patient-identity').consentCheck({ sub: 'sub_none', purpose: 'NOT_A_PURPOSE' })).toEqual({ allowed: false });
  expect(await clients.get('patient-identity').consentCheck({})).toEqual({ allowed: false });
  expect(await clients.get('patient-identity').guardianCheck({ sub: 'sub_none', dependantId: 'dep_none' })).toEqual({ allowed: false });
  expect(await clients.get('patient-identity').guardianCheck({})).toEqual({ allowed: false });
});
it('provider-directory.availabilitySummary returns the existing public availability decision over the signed port', async () => {
  const r = await clients.get('provider-directory').availabilitySummary({ market: 'EG' });
  // The decision itself (its fields, e.g. existingRecordsAccessible) is the marketplace's and is asserted in the marketplace suite; the provider's part is resolving the market and forwarding the owner's answer, which this harness stands in for with fakeMarketplaceAvailability.
  expect(r).toMatchObject({ market: 'EG' });
  expect(typeof r.bookingOpen).toBe('boolean'); expect(typeof r.state).toBe('string');
  await expect(clients.get('provider-directory').availabilitySummary({})).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
});
// Platform 0.64.0+ (P12-04 pin; 0.87.0 adds updateCareFamilyGrantScopes and revokeCareFamilyGrant, also owner-only): some operations are registered ONLY on the serving owner of that op and are never wired on the Provider (the Provider owns neither the
// notify direct-send ops nor the patient-identity write commands). They stay declared, and this suite asserts they are NOT wired here, so no 501 stub is hidden.
const OWNER_ONLY: Record<string, string[]> = {
  notify: ['sendDirect', 'sendSecure', 'receiveInbound'],
  'patient-identity': ['offboardingRevokeRelationships', 'ensureProfile', 'updateProfile', 'incrementNoShow', 'performDeletion', 'addDependant', 'updateDependant', 'removeDependant', 'updateCareFamilyGrantScopes', 'revokeCareFamilyGrant'],
};
const checkPorts = (ports: PortName[]) => {
  const wired = registry.wired();
  for (const port of ports) {
    const ownerOnly = OWNER_ONLY[port] ?? [];
    const declared = Object.keys(PORT_DEFS[port].ops);
    for (const op of ownerOnly) { expect(declared).toContain(op); expect(wired).not.toContain(`${port}.${op}`); }
    for (const op of declared.filter((o) => !ownerOnly.includes(o))) expect(wired).toContain(`${port}.${op}`);
  }
};
it('every operation of the booking, pay and notify ports is wired to a handler (no 501 stub left on these ports), except the notify owner-only ops', () => {
  checkPorts(['booking', 'pay', 'notify'] as PortName[]);
});
it('every operation of the provider-directory and patient-identity ports is wired to a handler (no 501 stub left on these ports), except the patient-identity owner-only write commands', () => {
  checkPorts(['provider-directory', 'patient-identity'] as PortName[]);
});
it('the money and booking commands are wired: missing identifiers are a definitive 400 INVALID_INPUT, not 501 PORT_OP_NOT_WIRED', async () => {
  await expect(clients.get('pay').createDeposit({}, { idempotencyKey: 'deposit:x' })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  await expect(clients.get('booking').confirm({}, { idempotencyKey: 'confirm:x' })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  await expect(clients.get('booking').hold({}, { idempotencyKey: 'hold:x' })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
});
