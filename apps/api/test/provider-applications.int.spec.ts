import { validateEvent } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { ProviderApplicationsService } from '../src/provider-applications/provider-applications-public';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';

/**
 * OB-09 / OB-11 (onboarding backlog, 4 Dec 2026): provider applications on the @kiorly/engines onboarding workflow.
 * Idempotent create, no duplicates under concurrency, compare-and-set commands, person-only task verification, server-side activation gates, lifecycle
 * events with correlation and causation ids, fail-closed markets. Every row is synthetic.
 */
const BASE = '/api/v1/provider-applications';
const body = (o: Record<string, unknown> = {}) => ({ orgRef: 'org_pa_1', market: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE', ...o });
const DOCS = ['national_id', 'commercial_registration', 'tax_registration_card', 'facility_licence', 'bank_proof', 'pharmacy_licence', 'syndicate_card', 'professional_licence'];
const CREDS = ['commercial_registry_entry', 'moh_facility', 'eda_pharmacy', 'pharmacists_syndicate'];

describe('provider applications (OB-09, OB-11)', () => {
  let c: TestCtx; let ops: { Authorization: string };
  const create = (key: string | null, b = body()) => { const r = c.http().post(BASE).set(ops); if (key) r.set('Idempotency-Key', key); return r.send(b); };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); delete process.env.KIORLY_ENV; });
  beforeEach(async () => { await c.reset(); ops = await c.as('ops_pa', { roles: ['ops_admin'] }); delete process.env.KIORLY_ENV; });

  it('create is idempotent per Idempotency-Key: same body replays (200), another body is refused (409); no key is 400; an unknown market fails closed (422)', async () => {
    const first = await create('idem-0001').expect(201);
    expect(first.body).toMatchObject({ status: 'DRAFT', market: 'EG', verificationMode: 'FIXTURE', revision: 0 });
    expect(first.body.applicationId).toMatch(/^pap_/);
    const again = await create('idem-0001').expect(200); expect(again.body.applicationId).toBe(first.body.applicationId);
    expect((await create('idem-0001', body({ verticals: ['LAB'] })).expect(409)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await create(null).expect(400)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await create('idem-0002', body({ orgRef: 'org_sa', market: 'SA' })).expect(422)).body.code).toBe('MARKET_NOT_SUPPORTED');
    expect(await c.prisma.providerApplication.count()).toBe(1);
    expect(first.body.tasks.map((t: any) => t.taskKey).sort()).toEqual([...DOCS, ...CREDS].sort()); // the EG pack for a single-branch pharmacy
  });

  it('concurrent submissions never create duplicates: 8 parallel creates with the same key answer one application, 8 with different keys leave exactly one open application', async () => {
    const same = await Promise.all(Array.from({ length: 8 }, () => create('idem-same-01')));
    expect(new Set(same.map((r) => r.body.applicationId)).size).toBe(1); expect(same.every((r) => [200, 201].includes(r.status))).toBe(true);
    const diff = await Promise.all(Array.from({ length: 8 }, (_, i) => create(`idem-diff-${i}0`, body({ orgRef: 'org_pa_2' }))));
    expect(diff.filter((r) => r.status === 201)).toHaveLength(1);
    expect(diff.filter((r) => r.status === 409).every((r) => r.body.code === 'APPLICATION_ALREADY_OPEN')).toBe(true);
    expect(await c.prisma.providerApplication.count({ where: { orgRef: 'org_pa_2' } })).toBe(1);
  });

  it('commands use compare-and-set: parallel evidence on different tasks all land; an illegal transition is refused with the engine code', async () => {
    const id = (await create('idem-cas-01').expect(201)).body.applicationId as string;
    const r = await Promise.all(DOCS.map((k) => c.http().post(`${BASE}/${id}/tasks/${k}/evidence`).set(ops).send({ evidenceRef: `obj://synthetic/${k}` })));
    expect(r.every((x) => x.status === 200)).toBe(true);
    const app = (await c.http().get(`${BASE}/${id}`).set(ops).expect(200)).body;
    for (const k of DOCS) expect(app.tasks.find((t: any) => t.taskKey === k)).toMatchObject({ status: 'SUBMITTED', evidenceRefs: [`obj://synthetic/${k}`] });
    expect(app.revision).toBe(DOCS.length);
    expect((await c.http().post(`${BASE}/${id}/transitions`).set(ops).send({ to: 'ACTIVATED' }).expect(409)).body.code).toBe('ILLEGAL_TRANSITION');
  });

  it('a status change emits ProviderApplicationStatusChanged (valid contract, correlationId = application, causationId = command key, no PHI)', async () => {
    const id = (await create('idem-evt-01').expect(201)).body.applicationId as string;
    await c.http().post(`${BASE}/${id}/submit`).set(ops).set('Idempotency-Key', 'cmd-submit-0001').expect(200);
    const rows = await c.prisma.outboxEvent.findMany({ where: { type: 'ProviderApplicationStatusChanged', aggregateId: id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => (r.payload as any).to)).toEqual(['DRAFT', 'SUBMITTED']);
    const last = rows[1]!.payload as any;
    expect(last).toMatchObject({ from: 'DRAFT', to: 'SUBMITTED', correlationId: id, causationId: 'cmd-submit-0001', verificationMode: 'FIXTURE', eventVersion: 1 });
    expect(validateEvent('ProviderApplicationStatusChanged', { eventId: 'e1', type: 'ProviderApplicationStatusChanged', aggregateType: 'ProviderApplication', aggregateId: id, occurredAt: new Date().toISOString(), data: last }).valid).toBe(true);
    // replaying the same command key changes nothing and emits nothing new
    await c.http().post(`${BASE}/${id}/submit`).set(ops).set('Idempotency-Key', 'cmd-submit-0001').expect(200);
    expect(await c.prisma.outboxEvent.count({ where: { type: 'ProviderApplicationStatusChanged', aggregateId: id } })).toBe(2);
  });

  it('OB-11: activation gates are server side; FIXTURE never opens them even with every task verified by a person; PRODUCTION opens nothing while a mandatory task is unmet', async () => {
    const id = (await create('idem-gate-01').expect(201)).body.applicationId as string;
    for (const k of [...DOCS, ...CREDS]) {
      await c.http().post(`${BASE}/${id}/tasks/${k}/evidence`).set(ops).send({ evidenceRef: `obj://synthetic/${k}` }).expect(200);
      await c.http().post(`${BASE}/${id}/tasks/${k}/decision`).set(ops).send({ decision: 'VERIFIED', expiresOn: '2030-01-01' }).expect(200);
    }
    const fixture = (await c.http().get(`${BASE}/${id}/activation-gates`).set(ops).expect(200)).body;
    expect(fixture.unmetMandatory).toEqual([]);
    for (const g of fixture.gates) { expect(g.open).toBe(false); expect(g.blockedBy).toContain('NOT_PRODUCTION_VERIFIED'); }
    process.env.KIORLY_ENV = 'prod';
    const pid = (await create('idem-gate-02', body({ orgRef: 'org_pa_prod' })).expect(201)).body.applicationId as string;
    const prod = (await c.http().get(`${BASE}/${pid}/activation-gates`).set(ops).expect(200)).body;
    expect(prod.gates.find((g: any) => g.gate === 'MARKETPLACE_PARTICIPATION')).toMatchObject({ open: false });
    expect(prod.unmetMandatory.length).toBeGreaterThan(0);
  });

  it('OB-18: an expired credential restricts only the capability it backs (marketplace listing), never the whole provider; nothing re-activates by itself', async () => {
    process.env.KIORLY_ENV = 'prod'; // PRODUCTION: a person verifies real documents
    const listingRow = (id: string, tenantId: string) => ({ id, tenantId, clinicId: `cl_${id}`, clinicianId: `dr_${id}`, status: 'LIVE', sourceVersion: '2026-12-01T00:00:00.000Z', raw: {} });
    await c.prisma.provider.createMany({ data: [listingRow('lst_exp_1', 'org_pa_exp'), listingRow('lst_other_1', 'org_other')] as never });
    const id = (await create('idem-exp-01', body({ orgRef: 'org_pa_exp' })).expect(201)).body.applicationId as string;
    for (const k of [...DOCS, ...CREDS]) {
      await c.http().post(`${BASE}/${id}/tasks/${k}/evidence`).set(ops).send({ evidenceRef: `obj://synthetic/${k}` }).expect(200);
      await c.http().post(`${BASE}/${id}/tasks/${k}/decision`).set(ops).send({ decision: 'VERIFIED', expiresOn: k === 'moh_facility' ? '2027-06-01' : '2030-01-01' }).expect(200);
    }
    // the activation facts come from Kiorly systems (agreements, subscription, Kiorly Pay), never from the partner
    await c.get(ProviderApplicationsService).command('system', id, { type: 'FACT', source: 'KIORLY', facts: { agreementsSigned: true, subscriptionReady: true, payReady: true, workspaceProvisioned: true, marketplaceEligible: true } });
    const gates = (await c.http().get(`${BASE}/${id}/activation-gates`).set(ops).expect(200)).body;
    expect(gates.gates.find((g: any) => g.gate === 'MARKETPLACE_PARTICIPATION').open).toBe(true);
    for (const to of ['SUBMITTED', 'AWAITING_MANUAL_REVIEW', 'RESTRICTED', 'ACTIVATED']) await c.http().post(`${BASE}/${id}/transitions`).set(ops).send({ to }).expect(200);
    const swept = await c.get(ProviderApplicationsService).sweepExpiredCredentials(new Date('2028-01-01T00:00:00Z'));
    expect(swept.lapsed).toBe(1);
    const after = (await c.http().get(`${BASE}/${id}`).set(ops).expect(200)).body;
    expect(after.status).toBe('RESTRICTED');
    expect(after.restrictedCapabilities).toEqual(['marketplace.listing']); // pharmacy.clinical_services stays available
    expect(after.tasks.find((t: any) => t.taskKey === 'moh_facility').status).toBe('EXPIRED');
    const act = await c.prisma.outboxEvent.findMany({ where: { type: 'ProviderActivationChanged', aggregateId: id } });
    expect(act.map((e) => (e.payload as any).scope)).toEqual([{ level: 'SERVICE', ref: 'marketplace.listing' }]);
    expect((act[0]!.payload as any)).toMatchObject({ gate: 'MARKETPLACE_PARTICIPATION', state: 'RESTRICTED', reasonCodes: ['CREDENTIAL_EXPIRED'], correlationId: id });
    const cred = await c.prisma.outboxEvent.findMany({ where: { type: 'ProviderCredentialStatusChanged' } });
    expect(cred.map((e) => (e.payload as any).status)).toEqual(['EXPIRED']);
    // the catalogue hides only this organisation's listings, and the Kiorly sync cannot put them back
    expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: 'lst_exp_1' } })).status).toBe('RESTRICTED');
    expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: 'lst_other_1' } })).status).toBe('LIVE');
    expect(await c.prisma.marketplaceRestriction.count({ where: { orgRef: 'org_pa_exp', liftedAt: null } })).toBe(1);
    // a second sweep changes nothing, and nothing re-activates by itself
    expect((await c.get(ProviderApplicationsService).sweepExpiredCredentials(new Date('2028-02-01T00:00:00Z'))).lapsed).toBe(0);
    expect((await c.http().get(`${BASE}/${id}`).set(ops).expect(200)).body.status).toBe('RESTRICTED');
    expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: 'lst_exp_1' } })).status).toBe('RESTRICTED');
    // a PERSON verifies the renewed licence: the engine lifts the restriction and only then do the listings come back
    await c.http().post(`${BASE}/${id}/tasks/moh_facility/evidence`).set(ops).send({ evidenceRef: 'obj://synthetic/moh_facility_renewed' }).expect(200);
    await c.http().post(`${BASE}/${id}/tasks/moh_facility/decision`).set(ops).send({ decision: 'VERIFIED', expiresOn: '2031-01-01' }).expect(200);
    expect((await c.http().get(`${BASE}/${id}`).set(ops).expect(200)).body.restrictedCapabilities).toEqual([]);
    expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: 'lst_exp_1' } })).status).toBe('LIVE');
    expect(await c.prisma.marketplaceRestriction.count({ where: { orgRef: 'org_pa_exp', liftedAt: null } })).toBe(0);
  });

  it('OB-11: a partner connection backed by a provider application goes live only when the engine opens MARKETPLACE_PARTICIPATION; without an application the existing path stands', async () => {
    const items = Object.fromEntries(['credentials', 'handshake', 'sync_dry_run', 'flags', 'market_pack', 'duplicates', 'documents'].map((k) => [k, { status: 'PASSED' }]));
    const conn = (id: string) => c.prisma.partnerConnection.create({ data: { id, kind: 'CLINIC', orgRef: `org_${id}`, name: 'Gate Clinic', statusTokenHash: 'x', status: 'APPROVED', requestedBy: 'ops_a', approvedBy: 'ops_b',
      checks: { items }, human: { documents: { by: 'ops_a', at: new Date().toISOString() }, licence: { by: 'ops_a', at: new Date().toISOString(), reference: 'EMS checked' }, fees: { by: 'ops_a', mode: 'STANDARD' } } } });
    await conn('pc_gate_linked'); await conn('pc_gate_legacy');
    const app = (await create('idem-golive-01', body({ orgRef: 'org_pc_gate_linked', verticals: ['CLINIC'], partnerConnectionId: 'pc_gate_linked' })).expect(201)).body;
    const refused = await c.http().post('/api/v1/admin/onboarding/partners/pc_gate_linked/go-live').set(ops).expect(409);
    expect(refused.body).toMatchObject({ code: 'ACTIVATION_GATES_CLOSED', applicationId: app.applicationId });
    expect(refused.body.blockedBy).toEqual(expect.arrayContaining(['NOT_PRODUCTION_VERIFIED']));
    expect((await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id: 'pc_gate_linked' } })).status).toBe('APPROVED');
    const legacy = await c.http().post('/api/v1/admin/onboarding/partners/pc_gate_legacy/go-live').set(ops);
    expect(legacy.body.code).not.toBe('ACTIVATION_GATES_CLOSED');
    // one-way migration: attach the legacy connection to an application; from then on go-live follows the gates, and it cannot be detached or re-attached
    await conn('pc_gate_migrate');
    const mig = (await create('idem-golive-02', body({ orgRef: 'org_pc_gate_migrate', verticals: ['CLINIC'] })).expect(201)).body.applicationId;
    expect((await c.http().post(`${BASE}/${mig}/attach-connection`).set(ops).send({ partnerConnectionId: 'pc_gate_linked' }).expect(409)).body.code).toBe('ORGANISATION_MISMATCH'); // another organisation's connection (it is also attached already)
    expect((await c.http().post(`${BASE}/${mig}/attach-connection`).set(ops).send({ partnerConnectionId: 'pc_gate_legacy' }).expect(409)).body.code).toBe('ORGANISATION_MISMATCH');
    await c.http().post(`${BASE}/${mig}/attach-connection`).set(ops).send({ partnerConnectionId: 'pc_gate_migrate' }).expect(200);
    expect((await c.http().post(`${BASE}/${mig}/attach-connection`).set(ops).send({ partnerConnectionId: 'pc_gate_migrate' }).expect(409)).body.code).toBe('ALREADY_ATTACHED');
    expect((await c.http().post('/api/v1/admin/onboarding/partners/pc_gate_migrate/go-live').set(ops).expect(409)).body.code).toBe('ACTIVATION_GATES_CLOSED');
  });

  it('OB-10: KYB records owners and evidence (tax card as a document only); KYC on the mock port is a recommendation that can only add a risk signal; wiring OFF is 403', async () => {
    const id = (await create('idem-kyx-01', body({ orgRef: 'org_pa_kyx' })).expect(201)).body.applicationId as string;
    const kyb = (o: Record<string, unknown> = {}) => c.http().post(`${BASE}/${id}/kyb`).set(ops).send({ legalForm: 'LLC', commercialRegistrationEvidenceRef: 'obj://synthetic/cr', taxCardEvidenceRef: 'obj://synthetic/tax', beneficialOwners: [{ personRef: 'sub_owner_a', sharePercent: 60 }, { personRef: 'sub_owner_b', sharePercent: 40 }], ...o });
    expect((await kyb({ beneficialOwners: [{ personRef: 'sub_owner_a', sharePercent: 70 }, { personRef: 'sub_owner_b', sharePercent: 40 }] }).expect(400)).body.code).toBe('SHARES_OVER_100');
    expect((await kyb({ commercialRegistrationEvidenceRef: undefined }).expect(400)).body.code).toBe('COMMERCIAL_REGISTRATION_REQUIRED');
    const v = (await kyb().expect(200)).body;
    expect(v.kyb).toMatchObject({ legalForm: 'LLC', taxCardIsDocumentOnly: true, status: 'OWNER_KYC_PENDING' }); expect(v.ownersNeedingKyc).toEqual(['sub_owner_a', 'sub_owner_b']);
    // KYC: wiring OFF is 403, ON with the mock family returns a recommendation; names are never stored
    expect((await c.http().post(`${BASE}/${id}/kyc`).set(ops).send({ personRef: 'sub_owner_a', givenName: 'Synthetic', familyName: 'Owner' }).expect(403)).body.code).toBe('WIRING_OFF');
    process.env.KX_WIRE_KYC_IDENTITY = 'true';
    c.get(ProvidersService).useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging', PROVIDERS_KYC_IDENTITY_ENABLED: '1' } as never, doc: null });
    try {
      let s = (await c.http().post(`${BASE}/${id}/kyc`).set(ops).send({ personRef: 'sub_owner_a', givenName: 'Synthetic', familyName: 'Owner' }).expect(200)).body;
      const check = s.kyc[0]; expect(check).toMatchObject({ personRef: 'sub_owner_a', status: 'PENDING', decisionRequired: true });
      for (let i = 0; i < 5 && s.kyc[0].status !== 'COMPLETE'; i++) s = (await c.http().post(`${BASE}/${id}/kyc/${check.checkId}/refresh`).set(ops).expect(200)).body;
      expect(s.kyc[0].status).toBe('COMPLETE'); expect(['CLEAR', 'REVIEW', 'REJECT']).toContain(s.kyc[0].recommendation);
      const app = (await c.http().get(`${BASE}/${id}`).set(ops).expect(200)).body;
      if (s.kyc[0].recommendation === 'CLEAR') expect(app.riskSignals).toEqual([]); else expect(app.riskSignals).toEqual([`KYC_${s.kyc[0].recommendation}`]);
      expect(app.tasks.every((t: any) => t.status !== 'VERIFIED')).toBe(true); // a KYC result never verifies a task
      const stored = JSON.stringify(await c.prisma.providerVerificationCheck.findMany());
      expect(stored).not.toMatch(/Synthetic|Owner"/);
      expect(s.ownersNeedingKyc).toEqual(['sub_owner_b']);
    } finally { delete process.env.KX_WIRE_KYC_IDENTITY; }
  });

  it('DEF-OB-01: a multi-vertical application still emits its lifecycle event (the policy version in the event fits the contract)', async () => {
    const r = await create('idem-mv-01', body({ orgRef: 'org_pa_mv', verticals: ['CLINIC', 'LAB', 'PHARMACY'], organizationType: 'MULTI_VERTICAL' })).expect(201);
    const rows = await c.prisma.outboxEvent.findMany({ where: { type: 'ProviderApplicationStatusChanged', aggregateId: r.body.applicationId } });
    expect(rows).toHaveLength(1);
    const v = (rows[0]!.payload as any).policyPackVersion as string;
    expect(r.body.policyPackVersion.length).toBeGreaterThan(60); // longer than the 1.72.0 limit that dropped the event
    expect(v).toBe(r.body.policyPackVersion); // contracts 1.78.0 takes up to 255, so the event carries the full composed version
  });

  it('DEF-OB-02: verifying a credential whose expiry date has already passed is refused and the task stays unmet', async () => {
    const id = (await create('idem-past-01', body({ orgRef: 'org_pa_past' })).expect(201)).body.applicationId as string;
    await c.http().post(`${BASE}/${id}/tasks/pharmacy_licence/evidence`).set(ops).send({ evidenceRef: 'obj://synthetic/old' }).expect(200);
    expect((await c.http().post(`${BASE}/${id}/tasks/pharmacy_licence/decision`).set(ops).send({ decision: 'VERIFIED', expiresOn: '2020-01-01' }).expect(422)).body.code).toBe('EXPIRY_IN_PAST');
    const app = (await c.http().get(`${BASE}/${id}`).set(ops).expect(200)).body;
    expect(app.tasks.find((t: any) => t.taskKey === 'pharmacy_licence').status).not.toBe('VERIFIED');
    expect((await c.http().get(`${BASE}/${id}/activation-gates`).set(ops).expect(200)).body.unmetMandatory).toContain('pharmacy_licence');
  });

  it('DEF-OB-04: an application can only link a connection of the same organisation whose kind is among its verticals, and only one not already linked', async () => {
    const mk = (id: string, orgRef: string, kind: string) => c.prisma.partnerConnection.create({ data: { id, kind, orgRef, name: 'Synthetic', statusTokenHash: 'x', status: 'LIVE' } });
    await mk('pc_foreign_rad', 'org_other_rad', 'RADIOLOGY'); await mk('pc_own_lab', 'org_pa_link', 'LAB'); await mk('pc_own_clinic', 'org_pa_link', 'CLINIC');
    expect((await create('idem-link-01', body({ orgRef: 'org_pa_link', verticals: ['CLINIC'], partnerConnectionId: 'pc_foreign_rad' })).expect(409)).body.code).toBe('ORGANISATION_MISMATCH');
    expect((await create('idem-link-02', body({ orgRef: 'org_pa_link', verticals: ['CLINIC'], partnerConnectionId: 'pc_own_lab' })).expect(409)).body.code).toBe('CONNECTION_KIND_MISMATCH');
    expect((await create('idem-link-03', body({ orgRef: 'org_pa_link', verticals: ['CLINIC'], partnerConnectionId: 'pc_missing' })).expect(404)).body.code).toBe('PARTNER_CONNECTION_NOT_FOUND');
    await create('idem-link-04', body({ orgRef: 'org_pa_link', verticals: ['CLINIC'], partnerConnectionId: 'pc_own_clinic' })).expect(201);
    expect((await create('idem-link-05', body({ orgRef: 'org_pa_link', verticals: ['CLINIC', 'LAB'], partnerConnectionId: 'pc_own_clinic' })).expect(409)).body.code).toBe('CONNECTION_ALREADY_ATTACHED');
    expect(await c.prisma.providerApplication.count({ where: { partnerConnectionId: { in: ['pc_foreign_rad', 'pc_own_lab'] } } })).toBe(0);
  });

  it('only operators reach the API; a patient is refused', async () => {
    const patient = await c.as('amira');
    await c.http().post(BASE).set(patient).set('Idempotency-Key', 'idem-pat-01').send(body()).expect(403);
    await c.http().get(BASE).set(patient).expect(403);
  });
});
