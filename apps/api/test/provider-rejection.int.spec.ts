import { createCtx, TestCtx } from './harness';

/**
 * D-67 (applicant-facing rejection reasons): the HTTP path from an ops rejection with a public-safe reason code to the
 * applicant portal view. Synthetic data only; the applicant portal flag is opened for this test with a TEST-FIXTURE gate.
 */
const B = '/api/v1/applicant';
const APP = '/api/v1/provider-applications';
const pdf = () => Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF').toString('base64');
const NURSE = { market: 'EG', providerType: 'PROFESSIONAL', organizationType: 'INDEPENDENT_PROFESSIONAL', verticals: ['NURSE'], mode: 'B' };
const NURSE_ANSWERS = { practice_name_ar: 'منى عادل', governorate: 'CAIRO', city: 'Maadi', professional_licence_number: 'N-12345', professional_licence_expiry: '2031-05-01', syndicate_number: '778899' };
const NURSE_DOCS = ['national_id', 'bank_proof', 'professional_licence', 'syndicate_card'];

/**
 * Structural leak checks. A substring check for a number such as `0.87` on the serialised view is not a proof: the view carries
 * generated ids and ISO timestamps (`...:30.870Z` contains `0.87`), so it fails about once in a hundred runs for no reason.
 * These helpers look at real keys and real values instead.
 */
type Leaf = { path: string; value: unknown };
const walk = (node: unknown, path = '$', out: { keys: string[]; leaves: Leaf[] } = { keys: [], leaves: [] }) => {
  if (Array.isArray(node)) node.forEach((v, i) => walk(v, `${path}[${i}]`, out));
  else if (node !== null && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) { out.keys.push(k); walk(v, `${path}.${k}`, out); }
  } else out.leaves.push({ path, value: node });
  return out;
};
/** A standalone score token: not glued to other digits or a decimal point, so it never matches inside `30.870Z`. */
const SCORE_TOKEN = (n: string) => new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?!\\d)`);
/** Paths of every key named in `names` and every leaf that IS the number (or a string carrying it as its own token). */
const leaksOf = (view: unknown, names: string[], score: string): string[] => {
  const { keys, leaves } = walk(view);
  const re = SCORE_TOKEN(score);
  return [
    ...keys.filter((k) => names.includes(k)).map((k) => `key:${k}`),
    ...leaves.filter((l) => l.value === Number(score) || (typeof l.value === 'string' && re.test(l.value))).map((l) => `value:${l.path}`),
  ];
};

describe('D-67 applicant-facing rejection reasons (HTTP)', () => {
  let c: TestCtx; let mona: { Authorization: string }; let ops: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    mona = await c.as('sub_mona', { email: 'mona@example.test', emailVerified: true });
    ops = await c.as('ops_d67', { roles: ['ops_admin'] });
    const admin = await c.as('adm_d67', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/admin/flags/kiorly.provider_applicant_portal/gate').set(admin).send({ gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  });

  /** A submitted nurse application with every required document uploaded (no task verified yet). */
  const submitted = async (who: { Authorization: string } = mona) => {
    const d = (await c.http().post(`${B}/drafts`).set(who).send({ locale: 'en' }).expect(200)).body;
    let v = (await c.http().put(`${B}/drafts/${d.draftId}`).set(who).send({ version: d.version, setup: NURSE }).expect(200)).body;
    v = (await c.http().put(`${B}/drafts/${d.draftId}`).set(who).send({ version: v.version, answers: NURSE_ANSWERS }).expect(200)).body;
    v = (await c.http().post(`${B}/drafts/${d.draftId}/application`).set(who).expect(200)).body;
    for (const k of NURSE_DOCS) await c.http().post(`${B}/drafts/${d.draftId}/documents`).set(who).send({ taskKey: k, fileName: `${k}.pdf`, mimeType: 'application/pdf', contentBase64: pdf() }).expect(201);
    const sent = (await c.http().post(`${B}/drafts/${d.draftId}/submit`).set(who).send({ declaration: true }).expect(200)).body;
    expect(sent.application.status).toBe('SUBMITTED');
    return { draftId: d.draftId as string, appId: sent.application.applicationId as string };
  };

  it('ops rejects with a public reason code; the applicant sees that reason and the unmet requirements, never internal risk controls', async () => {
    const { draftId, appId } = await submitted();
    // an internal risk signal exists on the record before the decision; it must never reach the applicant view
    const row = await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: appId } });
    await c.prisma.providerApplication.update({ where: { id: appId }, data: { record: { ...(row.record as object), riskSignals: ['KYC_REJECT', 'NAME_MISMATCH'], duplicateScore: 0.87 } as never } });

    expect((await c.http().post(`${APP}/${appId}/transitions`).set(ops).send({ to: 'REJECTED', applicantReasonCode: 'HIGH_RISK' }).expect(400)).body.code).toBe('INVALID_REJECTION_REASON');
    expect((await c.http().post(`${APP}/${appId}/transitions`).set(ops).send({ to: 'REJECTED', applicantReasonCode: 'MISSING_DOCUMENTS', reason: 'synthetic' }).expect(200)).body.status).toBe('REJECTED');
    // the engine history carries only the strict token, never the internal note or the risk codes
    const stored = await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: appId } });
    const last = ((stored.record as { history: Array<{ to?: string; note?: string }> }).history).at(-1)!;
    expect(last).toMatchObject({ to: 'REJECTED', note: 'applicant-rejection:v1:MISSING_DOCUMENTS' });

    const view = (await c.http().get(`${B}/drafts/${draftId}`).set(mona).expect(200)).body;
    expect(view.application).toMatchObject({ status: 'REJECTED' });
    expect(view.editable).toBe(false);
    expect(view.rejection).toMatchObject({ reasonCode: 'MISSING_DOCUMENTS', messageKey: 'apply.rejection.MISSING_DOCUMENTS' });
    const missing = view.rejection.missingRequirements as Array<{ key: string; kind: string; state: string }>;
    for (const k of NURSE_DOCS) expect(missing.find((x) => x.key === k)).toMatchObject({ kind: 'DOCUMENT', state: 'UPLOADED' });
    expect(missing.every((x) => ['MISSING', 'UPLOADED', 'IN_REVIEW', 'NEEDS_REPLACEMENT', 'EXPIRED', 'WAITING', 'CHECKING', 'NOT_CONFIRMED', 'LAPSED'].includes(x.state))).toBe(true);
    const json = JSON.stringify(view);
    for (const secret of ['KYC_REJECT', 'NAME_MISMATCH', 'riskSignals', 'duplicateScore', 'synthetic', 'applicant-rejection:v1']) expect(json).not.toContain(secret);
    // the stored duplicate score: neither its field nor its value may appear anywhere in the applicant view (structural, not a substring)
    expect(leaksOf(view, ['duplicateScore', 'riskSignals'], '0.87')).toEqual([]);
    // a rejected application cannot be resubmitted or have its documents changed — the rejection gate is not weakened
    expect((await c.http().post(`${B}/drafts/${draftId}/resubmit`).set(mona).expect(409)).body.code).toBe('NOTHING_TO_RESUBMIT');
    expect((await c.http().post(`${B}/drafts/${draftId}/documents`).set(mona).send({ taskKey: 'national_id', fileName: 'id.pdf', mimeType: 'application/pdf', contentBase64: pdf() }).expect(409)).body.code).toBe('APPLICATION_LOCKED');
    // a non-rejection transition refuses the applicant-facing reason field (another applicant has their own open application)
    const other = await c.as('sub_d67_other', { email: 'other@example.test', emailVerified: true });
    const { appId: app2 } = await submitted(other);
    expect((await c.http().post(`${APP}/${app2}/transitions`).set(ops).send({ to: 'AWAITING_DOCUMENTS', applicantReasonCode: 'MISSING_DOCUMENTS' }).expect(400)).body.code).toBe('APPLICANT_REASON_NOT_ALLOWED');
  });

  it('a legacy free-text or internal-code rejection never echoes the note: the applicant gets the generic public reason and the unmet list', async () => {
    const { draftId, appId } = await submitted();
    await c.http().post(`${APP}/${appId}/transitions`).set(ops).send({ to: 'REJECTED', reason: 'HIGH_RISK: KYC mismatched the licence, score 0.87' }).expect(200);
    const view = (await c.http().get(`${B}/drafts/${draftId}`).set(mona).expect(200)).body;
    expect(view.rejection).toMatchObject({ reasonCode: 'NOT_APPROVED', messageKey: 'apply.rejection.NOT_APPROVED' });
    expect(view.rejection.missingRequirements.length).toBeGreaterThan(0);
    const json = JSON.stringify(view);
    for (const secret of ['HIGH_RISK', 'KYC mismatched', 'score']) expect(json).not.toContain(secret);
    // the score inside the ops note: no key, no number and no string in the view carries it as its own value
    expect(leaksOf(view, ['duplicateScore', 'riskSignals', 'note'], '0.87')).toEqual([]);
  });

  it('the existing correction loop keeps a human sentence but hides an internal ops queue code', async () => {
    const { draftId, appId } = await submitted();
    await c.http().post(`${APP}/${appId}/transitions`).set(ops).send({ to: 'AWAITING_MANUAL_REVIEW' }).expect(200);
    await c.http().post(`${APP}/${appId}/transitions`).set(ops).send({ to: 'AWAITING_PROVIDER_ACTION', reason: 'HIGH_RISK' }).expect(200);
    let asked = (await c.http().get(`${B}/drafts/${draftId}`).set(mona).expect(200)).body;
    expect(asked.application.status).toBe('AWAITING_PROVIDER_ACTION');
    expect(asked.correctionReason).toBeNull();
    // back to a queue that lets ops ask again with a human sentence: the sentence is shown as before
    await c.http().post(`${APP}/${appId}/transitions`).set(ops).send({ to: 'DOCUMENTS_PROCESSING' }).expect(200);
    await c.http().post(`${APP}/${appId}/transitions`).set(ops).send({ to: 'AWAITING_PROVIDER_ACTION', reason: 'The licence copy is blurred; please upload a clear copy of both sides' }).expect(200);
    asked = (await c.http().get(`${B}/drafts/${draftId}`).set(mona).expect(200)).body;
    expect(asked.correctionReason).toBe('The licence copy is blurred; please upload a clear copy of both sides');
  });
});
