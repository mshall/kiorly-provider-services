import { createServer, type Server } from 'node:http';
import { forbidden, notFound } from '@kiorly/platform/common/errors';
import { ProviderPortHandlers } from '../provider-ports/provider-port-handlers';
import { HttpPortTransport } from '@kiorly/platform/service-ports/http-port-transport';
import { PortClients } from '@kiorly/platform/service-ports/port-clients';
import { PORT_DEFS } from '@kiorly/platform/service-ports/port-definitions';
import { MemoryPortStateStore } from '@kiorly/platform/service-ports/port-state-store';
import { PortRegistry } from '@kiorly/platform/service-ports/port-registry';
import { PortServerController } from '@kiorly/platform/service-ports/port-server';
import { SharedPortHandlers } from '@kiorly/platform/service-ports/shared-port-handlers';

const SUB = 'sub_w404';
const DEP = 'dep_w404';
const SECRET = 'ds5e-port-ops-pair-secret-0123456789abcdef';

const hasConsent = jest.fn(async (sub: string, purpose: string) => sub === SUB && purpose === 'REMINDERS');
const assertGuardian = jest.fn(async (sub: string, dependantId: string) => {
  if (sub !== SUB || (dependantId !== DEP && dependantId !== 'dep_expired')) throw forbidden('NOT_GUARDIAN', 'Not a guardian of this dependant');
  if (dependantId === 'dep_expired') throw forbidden('GUARDIAN_ACCESS_EXPIRED', 'Dependant reached age of majority');
  return { id: dependantId, guardianSub: sub };
});
const getRow = jest.fn(async (id: string) => {
  if (id === 'prov_live') return { id, market: 'EG', nameEn: 'Dr A', specialty: 'dentistry' };
  throw notFound('PROVIDER_NOT_FOUND', 'Provider not found');
});
const publicDecision = jest.fn(async (market: string, o: Record<string, unknown> = {}) => ({
  market, state: 'LIVE', bookingOpen: true, showProviderCount: true, publicNotice: null, cta: 'NONE', label: null, indexable: true, existingRecordsAccessible: true, ...o,
}));
const patients = { hasConsent, assertGuardian, profileBySub: jest.fn() };
const catalog = { getRow, search: jest.fn() };
const availability = { publicDecision };

const build = (o: { withAvailability?: boolean } = {}) => {
  const registry = new PortRegistry();
  new SharedPortHandlers(registry, patients as never, {} as never, {} as never, {} as never).onModuleInit();
  new ProviderPortHandlers(registry, catalog as never, {} as never, {} as never, {} as never, o.withAvailability === false ? undefined : (availability as never)).onModuleInit();
  return registry;
};
const local = (registry: PortRegistry) => {
  const c = new PortClients(registry, new MemoryPortStateStore(), new HttpPortTransport({ env: {} }));
  c.env = {};
  return c;
};

beforeEach(() => { jest.clearAllMocks(); });

describe('provider-directory / patient-identity ops in process', () => {
  // Platform 0.64.0+ (P12-04 pin; 0.87.0 adds updateCareFamilyGrantScopes and revokeCareFamilyGrant, also owner-only): the patient-identity owner write commands are registered ONLY on a serving owner (`SEPARATION_PORT_PATIENT_IDENTITY_SERVE`),
  // so a service that does not serve the port (this one by default) never holds them. The declared set is still fully wired when the port is served.
  const withServe = <T>(value: string | undefined, fn: () => T): T => {
    const prev = process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE;
    if (value === undefined) delete process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE; else process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE = value;
    try { return fn(); } finally { if (prev === undefined) delete process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE; else process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE = prev; }
  };
  const OWNER_ONLY = ['offboardingRevokeRelationships', 'ensureProfile', 'updateProfile', 'incrementNoShow', 'performDeletion', 'addDependant', 'updateDependant', 'removeDependant', 'updateCareFamilyGrantScopes', 'revokeCareFamilyGrant'];

  it('every declared operation of provider-directory and patient-identity has a handler when the port is served', () => {
    const wired = withServe('true', () => build().wired());
    for (const port of ['provider-directory', 'patient-identity'] as const) for (const op of Object.keys(PORT_DEFS[port].ops)) expect(wired).toContain(`${port}.${op}`);
  });

  it('with the patient-identity port not served (the default here) every declared operation has a handler except the owner-only write commands, which are not registered', () => {
    const wired = withServe(undefined, () => build().wired());
    const declared = Object.keys(PORT_DEFS['patient-identity'].ops);
    for (const op of OWNER_ONLY) { expect(declared).toContain(op); expect(wired).not.toContain(`patient-identity.${op}`); }
    for (const op of declared.filter((o) => !OWNER_ONLY.includes(o))) expect(wired).toContain(`patient-identity.${op}`);
    for (const op of Object.keys(PORT_DEFS['provider-directory'].ops)) expect(wired).toContain(`provider-directory.${op}`);
  });
});

describe('patient-identity.consentCheck', () => {
  let clients: PortClients;
  beforeEach(() => { clients = local(build()); });
  it('allows only a definite granted consent for a known purpose, through PatientService.hasConsent', async () => {
    await expect(clients.get('patient-identity').consentCheck({ sub: SUB, purpose: 'REMINDERS' })).resolves.toEqual({ allowed: true });
    expect(hasConsent).toHaveBeenCalledWith(SUB, 'REMINDERS');
  });
  it('denies an ungranted consent, an unknown subject, an unknown purpose and malformed input (never allows by default)', async () => {
    await expect(clients.get('patient-identity').consentCheck({ sub: SUB, purpose: 'MARKETING_EMAIL' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').consentCheck({ sub: 'sub_unknown', purpose: 'REMINDERS' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').consentCheck({ sub: SUB, purpose: 'NOT_A_PURPOSE' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').consentCheck({})).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').consentCheck({ sub: '  ', purpose: 'REMINDERS' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').consentCheck(null as never)).resolves.toEqual({ allowed: false });
    expect(hasConsent).toHaveBeenCalledTimes(2); // unknown purpose and malformed input never reach the consent service
  });
  it('keeps the documented deny shape when the consent service reports false', async () => {
    hasConsent.mockResolvedValueOnce(false);
    await expect(clients.get('patient-identity').consentCheck({ sub: SUB, purpose: 'REMINDERS' })).resolves.toEqual({ allowed: false });
  });
});

describe('patient-identity.guardianCheck', () => {
  let clients: PortClients;
  beforeEach(() => { clients = local(build()); });
  it('allows a live guardian relationship, through PatientService.assertGuardian', async () => {
    await expect(clients.get('patient-identity').guardianCheck({ sub: SUB, dependantId: DEP })).resolves.toEqual({ allowed: true });
    expect(assertGuardian).toHaveBeenCalledWith(SUB, DEP);
  });
  it('denies a non-guardian, an expired guardian access, an unknown dependant and malformed input', async () => {
    await expect(clients.get('patient-identity').guardianCheck({ sub: SUB, dependantId: 'dep_other' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').guardianCheck({ sub: SUB, dependantId: 'dep_expired' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').guardianCheck({ sub: 'sub_unknown', dependantId: DEP })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').guardianCheck({ sub: SUB, dependantId: 'dep_missing' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').guardianCheck({})).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').guardianCheck({ sub: SUB, dependantId: '   ' })).resolves.toEqual({ allowed: false });
    await expect(clients.get('patient-identity').guardianCheck(null as never)).resolves.toEqual({ allowed: false });
    expect(assertGuardian).toHaveBeenCalledTimes(4); // malformed input never reaches the service
  });
  it('never turns an unexpected failure into an allow', async () => {
    assertGuardian.mockRejectedValueOnce(new Error('identity store down'));
    await expect(clients.get('patient-identity').guardianCheck({ sub: SUB, dependantId: DEP })).rejects.toThrow('identity store down');
  });
});

describe('provider-directory.availabilitySummary', () => {
  let clients: PortClients;
  beforeEach(() => { clients = local(build()); });
  it('resolves the market of providerId and returns the existing AvailabilityService.publicDecision shape unchanged', async () => {
    const r = await clients.get('provider-directory').availabilitySummary({ providerId: 'prov_live', careType: 'PHYSIOTHERAPY', district: 'nasr-city', homeVisit: true });
    expect(r).toMatchObject({ market: 'EG', state: 'LIVE', bookingOpen: true, existingRecordsAccessible: true });
    expect(getRow).toHaveBeenCalledWith('prov_live');
    expect(publicDecision).toHaveBeenCalledWith('EG', { mode: 'MARKETPLACE_DISCOVERY', operationClass: 'C9', careType: 'PHYSIOTHERAPY', district: 'nasr-city', homeVisit: true });
  });
  it('accepts a market directly and forwards only the optional facts the caller named', async () => {
    await clients.get('provider-directory').availabilitySummary({ market: 'SA', depositRequired: true, userEligible: false, forTransaction: true });
    expect(publicDecision).toHaveBeenCalledWith('SA', { mode: 'MARKETPLACE_DISCOVERY', operationClass: 'C9', depositRequired: true, userEligible: false, forTransaction: true });
  });
  it('fails closed: missing identifiers are refused, an unknown provider is 404 and no availability handle is 503 (never an open answer)', async () => {
    await expect(clients.get('provider-directory').availabilitySummary({})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(clients.get('provider-directory').availabilitySummary({ providerId: 'prov_missing' })).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND' });
    const noHandle = local(build({ withAvailability: false }));
    await expect(noHandle.get('provider-directory').availabilitySummary({ market: 'EG' })).rejects.toMatchObject({ status: 503, code: 'AVAILABILITY_UNAVAILABLE' });
  });
});

describe('DS-5e ops over signed HTTP (contract)', () => {
  let server: Server; let baseUrl: string; let registry: PortRegistry;
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    for (const k of ['SEPARATION_PORT_SECRET', 'SEPARATION_PORT_PROVIDER_DIRECTORY_SERVE', 'SEPARATION_PORT_PATIENT_IDENTITY_SERVE']) saved[k] = process.env[k];
    process.env.SEPARATION_PORT_SECRET = SECRET;
    process.env.SEPARATION_PORT_PROVIDER_DIRECTORY_SERVE = 'true';
    process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE = 'true';
    registry = build();
    const ctl = new PortServerController(registry, new MemoryPortStateStore());
    server = createServer((rq, rs) => {
      const chunks: Buffer[] = []; rq.on('data', (c) => chunks.push(c)); rq.on('end', async () => {
        const [port, op] = (rq.url ?? '').replace('/api/v1/internal/ports/', '').split('/');
        const raw = Buffer.concat(chunks);
        const res = { status(n: number) { rs.statusCode = n; return res; }, json(b: unknown) { rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify(b)); }, setHeader: (k: string, v: string) => rs.setHeader(k, v) };
        await ctl.handle(port, op, { rawBody: raw, headers: rq.headers, body: raw.length ? JSON.parse(raw.toString()) : {} }, res);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const remote = () => {
    const env = {
      SEPARATION_PEER_PROVIDER_URL: baseUrl, SEPARATION_PEER_SHARED_URL: baseUrl, SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'marketplace',
      SEPARATION_PORT_PROVIDER_DIRECTORY_REMOTE: 'true', SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true',
    };
    const c = new PortClients(registry, new MemoryPortStateStore(), new HttpPortTransport({ env, retries: 0, sleep: async () => undefined }));
    c.env = env;
    return c;
  };
  it('round-trips all three ops through the signed server with the same allow/deny results as in process', async () => {
    const c = remote();
    await expect(c.get('patient-identity').consentCheck({ sub: SUB, purpose: 'REMINDERS' })).resolves.toEqual({ allowed: true });
    await expect(c.get('patient-identity').guardianCheck({ sub: SUB, dependantId: DEP })).resolves.toEqual({ allowed: true });
    await expect(c.get('provider-directory').availabilitySummary({ providerId: 'prov_live', district: 'nasr-city' })).resolves.toMatchObject({ market: 'EG', state: 'LIVE', bookingOpen: true });
    expect(publicDecision).toHaveBeenCalledWith('EG', { mode: 'MARKETPLACE_DISCOVERY', operationClass: 'C9', district: 'nasr-city' });
  });
  it('fails closed remotely: deny shapes cross the wire and a port with SERVE off is 404', async () => {
    const c = remote();
    await expect(c.get('patient-identity').consentCheck({ sub: 'sub_unknown', purpose: 'REMINDERS' })).resolves.toEqual({ allowed: false });
    await expect(c.get('patient-identity').consentCheck({ sub: SUB, purpose: 'NOT_A_PURPOSE' })).resolves.toEqual({ allowed: false });
    await expect(c.get('patient-identity').guardianCheck({ sub: SUB, dependantId: 'dep_other' })).resolves.toEqual({ allowed: false });
    await expect(c.get('provider-directory').availabilitySummary({})).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE = 'false';
    await expect(c.get('patient-identity').consentCheck({ sub: SUB, purpose: 'REMINDERS' })).rejects.toMatchObject({ status: 404, code: 'PORT_NOT_SERVED' });
    process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE = 'true';
  });
});
