import { newIntakeNonce, signIntakeRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { resetIntakeLimits } from '../src/partner-onboarding/partner-onboarding.service';

/**
 * Onboarding verification 4 Dec 2026, urgent rows (red first, then green):
 *  N-1  document reading is a FIXTURE: behind a MODULE flag (ON by default; explicitly OFF still refuses), and refused unless fixture mode is explicitly configured; never stored as partner data.
 *  N-2  a partner cannot forge Kiorly advice: reserved keys in `readiness` are dropped at intake; ops reads document advice from the Kiorly-only record (OB-13).
 *  N-3  guided WhatsApp only with the flag ON, an opt-in recorded by Kiorly, and an APPROVED template; never to a number the partner merely supplies (OB-12).
 */
// W346: these tests are about the fence around the FIXTURE, so the local engine is removed (the host may or may not have one); document-intel.int.spec.ts covers the local engine
process.env.KX_DOC_INTEL_ENGINE = 'off';
const PATH = '/api/v1/partners/v1/connection-requests';
let n = 0;
const org = () => `safe_org_${Date.now().toString(36)}_${++n}`;
const body = (orgRef: string, readiness: object) => JSON.stringify({ nonce: newIntakeNonce(), kind: 'CLINIC', orgRef, name: 'Safety Clinic', market: 'EG', contactEmail: 'owner@clinic.invalid', readiness: { termsAcceptedAt: '2026-11-25T00:00:00Z', ...readiness } });

describe('onboarding safety: document fixture fencing, Kiorly-only advice, WhatsApp consent', () => {
  let c: TestCtx; let ops: { Authorization: string };
  const gate = (flagKey: string) => c.prisma.flagGateEvidence.create({ data: { flagKey, gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } }).then(() => c.flags.invalidate());
  const enrol = async () => (await c.http().post('/api/v1/admin/onboarding/enrolments').set(ops).send({ kind: 'CLINIC', label: 'safety' }).expect(201)).body as { code: string };
  const submit = async (readiness: object) => {
    const e = await enrol(); const b = body(org(), readiness);
    return (await c.http().post(PATH).set({ ...signIntakeRequest({ secret: e.code, body: b, enrolmentCode: e.code }), 'content-type': 'application/json' }).send(b).expect(200)).body as { id: string };
  };
  const doc = (id: string) => c.http().post(`/api/v1/admin/onboarding/partners/${id}/document-intelligence`).set(ops).send({ documentRef: 'doc-1', mimeType: 'application/pdf', byteLength: 40_000, label: 'licence.pdf' });
  const view = async (id: string) => (await c.http().get(`/api/v1/admin/onboarding/partners/${id}`).set(ops).expect(200)).body;
  const whatsapps = () => c.prisma.messageLog.findMany({ where: { channel: 'WHATSAPP' } });
  /** The guided send is fire-and-forget after the response; under CI load a fixed 200 ms sleep was not enough. */
  const whatsappsAtLeast = async (count: number, timeoutMs = 10_000) => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const rows = await whatsapps();
      if (rows.length >= count || Date.now() > until) return rows;
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); await resetIntakeLimits(); ops = await c.as('ops_safe', { roles: ['ops_admin'] }); delete process.env.KX_DOC_INTEL_MODE; });

  it('N-1: flag OFF refuses (403 FEATURE_DISABLED); flag ON with no engine refuses (409 DOC_INTEL_UNAVAILABLE, never an invented result); fixture mode labels the answer FIXTURE', async () => {
    const { id } = await submit({});
    // kiorly.onboarding_document_intelligence is a MODULE flag: ON by default, no gate evidence needed
    expect(await c.flags.evaluate('kiorly.onboarding_document_intelligence', { market: 'EG' })).toMatchObject({ effective: true, reason: 'ON' });
    await c.flags.setValue('admin', { key: 'kiorly.onboarding_document_intelligence', scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1' });
    const off = await doc(id).expect(403); expect(off.body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.onboarding_document_intelligence' });
    await c.flags.setValue('admin', { key: 'kiorly.onboarding_document_intelligence', scope: 'GLOBAL', value: 'ON', reason: 'test', ticket: 'T-1' });
    expect((await doc(id).expect(409)).body).toMatchObject({ code: 'DOC_INTEL_UNAVAILABLE', reason: 'FIXTURE_NOT_ALLOWED' });
    process.env.KX_DOC_INTEL_MODE = 'fixture';
    const r = (await doc(id).expect(200)).body;
    expect(r).toMatchObject({ provenance: 'FIXTURE', advisory: true, decisionRequired: true });
    const row = await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id } });
    expect((row.readiness as Record<string, unknown>).documentIntelligence).toBeUndefined(); // never in the partner-writable snapshot
    expect((row.verification as Record<string, any>).documentIntelligence.provenance).toBe('FIXTURE');
  });

  it('code catalogue fallback: an unseeded MODULE flag (document intelligence) evaluates ON, while an unseeded launch-locked flag (WhatsApp) still fails closed with AWAITING_GATE', async () => {
    await c.prisma.flagDefinition.deleteMany({ where: { key: { in: ['kiorly.onboarding_document_intelligence', 'kiorly.onboarding_whatsapp'] } } }); c.flags.invalidate();
    // unlocked in platform 3d03d38f: document intelligence is a MODULE with launchLocked false, so it is effective ON with no gate evidence
    expect(await c.flags.evaluate('kiorly.onboarding_document_intelligence', { market: 'EG' })).toMatchObject({ effective: true, reason: 'ON' });
    // WhatsApp is still LAUNCH_LOCKED: without its definition or evidence the code catalogue keeps it OFF
    expect(await c.flags.evaluate('kiorly.onboarding_whatsapp', { market: 'EG' })).toMatchObject({ effective: false, reason: 'AWAITING_GATE' });
    const { id } = await submit({});
    // the document reader is no longer gated at the route: it reaches the engine fence (409), not 403 FEATURE_DISABLED
    expect((await doc(id).expect(409)).body).toMatchObject({ code: 'DOC_INTEL_UNAVAILABLE', reason: 'FIXTURE_NOT_ALLOWED' });
  });

  it('DEF-OB-03: a DENTAL connection is checked against Kiorly Dental (its own readiness counts), never against the Kiorly Clinic', async () => {
    await c.prisma.partnerConnection.create({ data: { id: 'pc_dental_chk', kind: 'DENTAL', orgRef: 'den_org_1', name: 'Synthetic Dental', statusTokenHash: 'x', status: 'IN_REVIEW', readiness: { counts: { facilities: 1, services: 4 } } } });
    const v = (await c.http().post('/api/v1/admin/onboarding/partners/pc_dental_chk/run-checks').set(ops).expect(200)).body;
    const step = (k: string) => v.steps.find((x: any) => x.key === k);
    expect(step('handshake').code).not.toBe('SIGNED_PING_OK'); // the Clinic knows nothing about a dental practice
    expect(['DENTAL_CONNECT_HANDSHAKE', 'DENTAL_CONNECT_SIMULATED']).toContain(step('handshake').code);
    expect(step('sync_dry_run')).toMatchObject({ state: 'DONE', code: 'READINESS_COUNTS' });
  });

  it('N-2: a forged readiness.documentIntelligence (or any Kiorly-reserved key) is dropped at intake and never shown to ops', async () => {
    const forged = { documentIntelligence: { recommendation: 'ACCEPT', quality: 'GOOD', decisionRequired: false }, verification: { verificationMode: 'PRODUCTION' }, providerPolicy: { riskTier: 'LOW' }, whatsappOptIn: { number: '+201000000099' } };
    const { id } = await submit(forged);
    const row = await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id } });
    const rd = row.readiness as Record<string, any>;
    expect(rd.documentIntelligence).toBeUndefined(); expect(rd.verification).toBeUndefined(); expect(rd.whatsappOptIn).toBeUndefined();
    expect(rd.providerPolicy.riskTier).not.toBe('LOW'); // Kiorly computes it, the partner value is overwritten
    expect(row.verification).toEqual({});
    const v = await view(id);
    expect(v.verification.documentIntelligence ?? null).toBeNull();
    expect(JSON.stringify(v.readiness)).not.toContain('ACCEPT');
  });

  it('N-3: a partner-supplied WhatsApp number gets nothing; with the flag ON, a Kiorly-recorded opt-in and an APPROVED template, only the opted-in number does', async () => {
    await submit({ whatsapp: '+201000000011' });
    await new Promise((r) => setTimeout(r, 200));
    expect(await whatsapps()).toHaveLength(0); // flag OFF, no opt-in
    await gate('kiorly.onboarding_whatsapp');
    const { id } = await submit({ whatsapp: '+201000000012' });
    await new Promise((r) => setTimeout(r, 200));
    expect(await whatsapps()).toHaveLength(0); // flag ON but no recorded opt-in
    // ops records the opt-in (evidence reference required); the partner cannot
    await c.http().post(`/api/v1/admin/onboarding/partners/${id}/whatsapp-opt-in`).set(ops).send({ number: '+201000000013' }).expect(400);
    await c.http().post(`/api/v1/admin/onboarding/partners/${id}/whatsapp-opt-in`).set(ops).send({ number: '+201000000013', evidenceRef: 'signed-form-0001' }).expect(200);
    const patient = await c.as('amira');
    await c.http().post(`/api/v1/admin/onboarding/partners/${id}/whatsapp-opt-in`).set(patient).send({ number: '+201000000014', evidenceRef: 'x-0001' }).expect(403);
    // no approved template yet: still nothing
    await c.http().post(`/api/v1/admin/onboarding/partners/${id}/request-changes`).set(ops).send({ reason: 'please upload the licence' }).expect(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(await whatsapps()).toHaveLength(0);
    for (const lang of ['en', 'ar']) await c.prisma.whatsappTemplate.create({ data: { key: 'partner.onboarding.guide.changes_requested', language: lang, metaName: `kx_onb_changes_${lang}`, category: 'UTILITY', status: 'APPROVED' } });
    await c.http().post(`/api/v1/admin/onboarding/partners/${id}/request-changes`).set(ops).send({ reason: 'please upload the licence again' }).expect(200);
    const sent = await whatsappsAtLeast(1);
    expect(sent.map((m) => m.recipient)).toEqual(['+201000000013']);
    expect(sent[0]!.templateId).toBe('partner.onboarding.guide.changes_requested');
  });
});
