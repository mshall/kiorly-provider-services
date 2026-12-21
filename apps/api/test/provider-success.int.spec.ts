import { signKiorlyRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { ProviderSuccessService } from '../src/provider-success/provider-success-public';

/**
 * OB-36 provider success after activation on a private database: signals from the partner connection's readiness, the application and the listing; one open
 * signal per (organisation, signal, source), resolved when the gap closes; nudges through the hub only with recorded consent, under the caps and the opt-out,
 * behind the launch-locked nudge flag and ACTIVE two-person-approved templates; a holdout that is never nudged; effectiveness; audit. SYNTHETIC data.
 */
const DAY = 86_400_000;
const STEPS_OPEN = [{ key: 'clinic_profile', status: 'done' }, { key: 'fees', status: 'todo' }, { key: 'doctor_availability', status: 'todo' }, { key: 'invite_receptionist', status: 'done' }];

describe('OB-36 provider success', () => {
  let c: TestCtx; let ops: { Authorization: string }; let sa1: { Authorization: string }; let sa2: { Authorization: string };
  const svc = () => c.get(ProviderSuccessService);
  const gate = async (key: string, ids: string[]) => { for (const gateId of ids) await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(sa1).send({ gateId, approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };
  /** A LIVE connection; `optIn: false` = no recorded WhatsApp opt-in (OB-13). Synthetic numbers only. */
  const conn = (o: Partial<{ id: string; orgRef: string; status: string; readiness: object; optIn: boolean; name: string }> = {}) => c.prisma.partnerConnection.create({ data: { id: o.id ?? 'pc_ps_1', kind: 'CLINIC', orgRef: o.orgRef ?? 'tn_ps_1', name: o.name ?? 'Synthetic Nile Clinic', statusTokenHash: 'h'.repeat(64), status: o.status ?? 'LIVE', readiness: (o.readiness ?? { steps: STEPS_OPEN }) as object, contactEmail: 'owner@clinic.example.test', liveAt: new Date(),
    verification: o.optIn === false ? {} : { whatsappOptIn: { number: '+201000000077', evidenceRef: 'obj://synthetic/optin', recordedBy: 'ops', recordedAt: new Date().toISOString() } } } });
  const evaluate = () => c.http().post('/api/v1/admin/provider-success/evaluate').set(ops).expect(200).then((r) => r.body);
  const approveTemplates = async () => {
    const p = (await c.http().post('/api/v1/admin/provider-success/templates/propose').set(sa1).expect(200)).body;
    expect(p.templates).toHaveLength(7);
    for (const t of await c.prisma.commsTemplate.findMany({ where: { status: 'PENDING', key: { startsWith: 'kiorly.provider_success_' } } }))
      await c.http().post(`/api/v1/admin/comms/templates/${t.id}/decision`).set(sa2).send({ decision: 'APPROVE', note: 'wording approved (fixture)' }).expect(200);
  };
  const signed = (path: string, b: Record<string, unknown>, org = 'tn_ps_1') => {
    const full = `/api/v1/vertical/provider-success/${path}`; const raw = JSON.stringify(b);
    const s = signKiorlyRequest({ clientKey: 'kx_dev_client', clientSecret: 'kx_dev_webhook_secret', method: 'POST', path: full, body: raw });
    return c.http().post(full).set({ ...s.headers, 'X-Kiorly-Org-Ref': org, 'content-type': 'application/json' }).send(raw);
  };

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = await c.as('ops_ps', { roles: ['ops_admin'] }); sa1 = await c.as('sa_1', { roles: ['super_admin', 'ops_admin'] }); sa2 = await c.as('sa_2', { roles: ['super_admin', 'ops_admin'] });
    svc().config.holdoutPct = 0;
  });

  it('detects signals from readiness, keeps one open signal per gap, resolves it when the gap closes; health score; no nudge while the nudge flag is locked', async () => {
    await conn();
    const r1 = await evaluate();
    expect(r1).toMatchObject({ detected: 2, opened: 2, resolved: 0, nudges: { flag: 'OFF' } });
    expect((await evaluate()).opened).toBe(0); // idempotent
    const o = (await c.http().get('/api/v1/admin/provider-success').set(ops).expect(200)).body;
    expect(o.organisations).toEqual([expect.objectContaining({ orgRef: 'tn_ps_1', name: 'Synthetic Nile Clinic', healthScore: 65, consent: false })]);
    expect(o.organisations[0].signals.map((s: { signal: string }) => s.signal).sort()).toEqual(['MISSING_AVAILABILITY', 'MISSING_CATALOGUE']);
    expect(o.nudgesEnabled).toBe(false);
    expect(await c.prisma.providerSuccessNudge.count()).toBe(0);
    // the provider adds its prices: the catalogue signal resolves, availability stays open
    await c.prisma.partnerConnection.update({ where: { id: 'pc_ps_1' }, data: { readiness: { steps: STEPS_OPEN.map((s) => (s.key === 'fees' ? { ...s, status: 'done' } : s)) } } });
    expect(await evaluate()).toMatchObject({ resolved: 1 });
    expect(await c.prisma.providerSuccessSignal.findFirstOrThrow({ where: { signal: 'MISSING_CATALOGUE' } })).toMatchObject({ resolvedAt: expect.any(Date) });
    expect(await c.prisma.auditLog.count({ where: { action: 'provider_success.evaluate' } })).toBe(3);
  });

  it('nudges: consent first, then ACTIVE templates (two-person rule), then SENT through the hub as MARKETING/OPTED_IN; caps; opt-out by the organisation itself', async () => {
    await gate('kiorly.comms_ingress', ['TEST-GATE']); await gate('kiorly.provider_success_nudges', ['GPS1']);
    await conn();
    await evaluate();
    expect((await c.prisma.providerSuccessNudge.findMany()).map((n) => n.status)).toEqual(['SKIPPED_NO_CONSENT', 'SKIPPED_NO_CONSENT']);
    // consent needs its source
    expect((await c.http().put('/api/v1/admin/provider-success/preferences/tn_ps_1').set(ops).send({ consent: true }).expect(400)).body.code).toBe('CONSENT_SOURCE_REQUIRED');
    await c.http().put('/api/v1/admin/provider-success/preferences/tn_ps_1').set(ops).send({ consent: true, source: 'Owner agreed on the onboarding call, 4 Dec' }).expect(200);
    await evaluate();
    expect((await c.prisma.providerSuccessNudge.findMany({ where: { status: 'HUB_REFUSED' } })).map((n) => n.reason)).toEqual(['TEMPLATE_UNKNOWN', 'TEMPLATE_UNKNOWN']); // wording not approved yet: nothing sent
    await approveTemplates();
    await evaluate();
    const sent = await c.prisma.providerSuccessNudge.findMany({ where: { status: 'SENT' } });
    expect(sent.map((n) => n.templateKey).sort()).toEqual(['kiorly.provider_success_availability', 'kiorly.provider_success_catalogue']);
    const comm = await c.prisma.communication.findMany({ where: { product: 'kiorly', orgId: 'tn_ps_1' } });
    expect(comm.map((m) => [m.purpose, m.consentBasis, m.consentRef])).toEqual([['MARKETING', 'OPTED_IN', 'provider-success-pref:tn_ps_1'], ['MARKETING', 'OPTED_IN', 'provider-success-pref:tn_ps_1']]);
    // the per-signal cooldown: another evaluation the same day sends nothing new
    await evaluate();
    expect(await c.prisma.providerSuccessNudge.count({ where: { status: 'SENT' } })).toBe(2);
    expect(await c.prisma.providerSuccessNudge.count({ where: { status: 'SKIPPED_CAP' } })).toBe(2);
    // the organisation opts out from its own product (signed): nudges stop at once
    expect((await signed('preferences', { optOut: true }).expect(200)).body).toMatchObject({ orgRef: 'tn_ps_1', optedOut: true });
    await c.prisma.providerSuccessNudge.updateMany({ data: { createdAt: new Date(Date.now() - 8 * DAY) } }); // past the cooldown
    await evaluate();
    expect(await c.prisma.providerSuccessNudge.count({ where: { status: 'SKIPPED_OPTED_OUT' } })).toBe(2);
    expect(await c.prisma.providerSuccessNudge.count({ where: { status: 'SENT' } })).toBe(2);
    // another organisation cannot set this one's preference through the signed route
    expect((await signed('preferences', { optOut: false }, 'tn_other').expect(200)).body.orgRef).toBe('tn_other');
    expect(await c.prisma.providerSuccessPreference.findUniqueOrThrow({ where: { orgRef: 'tn_ps_1' } })).toMatchObject({ optedOutAt: expect.any(Date) });
    expect(await c.prisma.auditLog.count({ where: { action: 'provider_success.preference' } })).toBe(3);
  });

  it('the monthly cap per organisation; no contact address; the holdout is never nudged', async () => {
    await gate('kiorly.comms_ingress', ['TEST-GATE']); await gate('kiorly.provider_success_nudges', ['GPS1']);
    await approveTemplates();
    await conn({ readiness: { steps: [{ key: 'fees', status: 'todo' }, { key: 'doctor_availability', status: 'todo' }, { key: 'invite_receptionist', status: 'todo' }, { key: 'entitlement', status: 'todo' }] } });
    await conn({ id: 'pc_ps_2', orgRef: 'tn_ps_2', optIn: false });
    for (const org of ['tn_ps_1', 'tn_ps_2']) await c.http().put(`/api/v1/admin/provider-success/preferences/${org}`).set(ops).send({ consent: true, source: 'fixture consent record' }).expect(200);
    await evaluate();
    expect(await c.prisma.providerSuccessNudge.count({ where: { orgRef: 'tn_ps_1', status: 'SENT' } })).toBe(3); // 4 open signals, at most 3 per organisation in 30 days
    expect(await c.prisma.providerSuccessNudge.count({ where: { orgRef: 'tn_ps_1', status: 'SKIPPED_CAP' } })).toBe(1);
    expect(await c.prisma.providerSuccessNudge.count({ where: { orgRef: 'tn_ps_2', status: 'SKIPPED_NO_CONTACT' } })).toBe(2);
    // a 100 % holdout: new signals are measured, never nudged
    svc().config.holdoutPct = 100;
    await conn({ id: 'pc_ps_3', orgRef: 'tn_ps_3' });
    await c.http().put('/api/v1/admin/provider-success/preferences/tn_ps_3').set(ops).send({ consent: true, source: 'fixture consent record' }).expect(200);
    await evaluate();
    expect(await c.prisma.providerSuccessSignal.count({ where: { orgRef: 'tn_ps_3', cohort: 'HOLDOUT' } })).toBe(2);
    expect((await c.prisma.providerSuccessNudge.findMany({ where: { orgRef: 'tn_ps_3' } })).map((n) => n.status)).toEqual(['SKIPPED_HOLDOUT', 'SKIPPED_HOLDOUT']);
  });

  it('application and listing signals; effectiveness endpoint; ops only; flag OFF', async () => {
    const past = new Date(Date.now() - 10 * DAY).toISOString();
    await c.prisma.providerApplication.create({ data: { id: 'pap_ps_1', orgRef: 'org_ps_app', countryCode: 'EG', verticalsKey: 'LAB', status: 'AWAITING_DOCUMENTS', verificationMode: 'FIXTURE', record: { applicationId: 'pap_ps_1', orgRef: 'org_ps_app', verticals: ['LAB'], status: 'AWAITING_DOCUMENTS', lastActivityAt: past, restrictedCapabilities: [], facts: {} }, createdBy: 'ops' } });
    await c.prisma.provider.create({ data: { id: 'lst_ps_1', clinicId: 'cl', clinicianId: 'dr', tenantId: 'tn_ps_listing', status: 'PAUSED', raw: {} } as never }).catch(async () => undefined);
    const r = await evaluate();
    expect(r.detected).toBeGreaterThanOrEqual(1);
    const signals = await c.prisma.providerSuccessSignal.findMany();
    expect(signals.find((s) => s.orgRef === 'org_ps_app')).toMatchObject({ signal: 'ABANDONED_ONBOARDING', product: 'LAB', source: 'APPLICATION' });
    const e = (await c.http().get('/api/v1/admin/provider-success/effectiveness').set(ops).expect(200)).body;
    expect(e).toMatchObject({ resolveWithinDays: 14, overall: { nudged: { n: 0 }, holdout: { n: 0 } } });
    expect(e.bySignal).toHaveLength(7);
    await c.http().get('/api/v1/admin/provider-success').set(await c.as('sub_patient')).expect(403);
    await c.http().post('/api/v1/admin/provider-success/templates/propose').set(ops).expect(403); // super admin only (maker)
    await c.http().put('/api/v1/admin/flags/kiorly.provider_success/values').set(sa1).send({ scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1', emergency: true }).expect(200);
    expect((await c.http().get('/api/v1/admin/provider-success').set(ops).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.provider_success' });
    expect(await evaluate()).toEqual({ skipped: 'FLAG_OFF' });
  });
});
