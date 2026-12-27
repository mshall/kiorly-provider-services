import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newIntakeNonce, signIntakeRequest } from '@kiorly/contracts';
import { STORAGE, type StorageAdapter } from '@kiorly/platform/common/storage';
import { createCtx, TestCtx } from './harness';
import { resetIntakeLimits } from '../src/partner-onboarding/partner-onboarding.service';

/**
 * W346 document intelligence, whole path: HTTP route -> flag -> applicant document (database row + encrypted object) -> engine process -> encrypted record on the connection ->
 * review queue -> human correction -> retention purge. The engine here is a TEST DOUBLE of the tesseract binary (fixtures/doc-intel/fake-tesseract.sh: canned output, reads no file),
 * so this suite proves the service wiring, tenancy, storage, encryption and honesty rules on every host; reading real pixels is proven by tesseract-engine.unit.spec.ts
 * (the real binary, required in CI) and by the measured benchmark.
 */
process.env.KX_DOC_INTEL_TESSERACT_BIN = process.env.KX_DOC_INTEL_TESSERACT_BIN ?? join(__dirname, 'fixtures/doc-intel/fake-tesseract.sh');
const PATH = '/api/v1/partners/v1/connection-requests';
let n = 0;
const uniq = () => `${Date.now().toString(36)}_${++n}`;
// KX_DOC_INTEL_REAL=1 (with KX_DOC_INTEL_TESSERACT_BIN pointing at a real tesseract) runs the same suite on a real synthetic page instead of the test double's canned output
const REAL = process.env.KX_DOC_INTEL_REAL === '1';
const BYTES = REAL ? readFileSync(join(__dirname, 'fixtures/doc-intel/en-licence-clean.jpg')) : Buffer.from('synthetic jpeg bytes for the test double (not a real document)');
const X = REAL ? { name: 'Elena Brennan', number: 'ML-284643', expiry: '2024-10-14', pat: /Brennan|ML-284643|2024-10-14/ } : { name: 'Daniel Hartwell', number: 'ML-551259', expiry: '2027-09-21', pat: /Hartwell|ML-551259|2027-09-21/ };

describe('document intelligence: local engine, tenancy, encryption, review, retention', () => {
  let c: TestCtx; let ops: { Authorization: string };
  const connect = async (orgRef: string) => {
    const e = (await c.http().post('/api/v1/admin/onboarding/enrolments').set(ops).send({ kind: 'CLINIC', label: 'docintel' }).expect(201)).body as { code: string };
    const b = JSON.stringify({ nonce: newIntakeNonce(), kind: 'CLINIC', orgRef, name: 'Synthetic Clinic', market: 'EG', contactEmail: 'owner@clinic.invalid', readiness: { termsAcceptedAt: '2026-11-25T00:00:00Z' } });
    return (await c.http().post(PATH).set({ ...signIntakeRequest({ secret: e.code, body: b, enrolmentCode: e.code }), 'content-type': 'application/json' }).send(b).expect(200)).body as { id: string };
  };
  const upload = async (orgRef: string, id: string, o: { scan?: string; bytes?: Buffer; sha?: string } = {}) => {
    const draftId = `pad_${id}`; const bytes = o.bytes ?? BYTES;
    await c.prisma.providerApplicantDraft.upsert({ where: { orgRef }, create: { id: draftId, sub: 'applicant_sub', orgRef }, update: {} });
    const draft = await c.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { orgRef } });
    const key = `applicant/${draft.id}/${id}`; await (c.app.get(STORAGE, { strict: false }) as StorageAdapter).put(key, bytes);
    await c.prisma.providerApplicantDocument.create({ data: { id, draftId: draft.id, taskKey: 'professional_licence', storageKey: key, fileName: 'licence.jpg', mimeType: 'image/jpeg', sizeBytes: bytes.length, sha256: o.sha ?? createHash('sha256').update(bytes).digest('hex'), scanVerdict: o.scan ?? 'CLEAN', uploadedBy: 'applicant_sub' } });
    return id;
  };
  const read = (conn: string, ref: string) => c.http().post(`/api/v1/admin/onboarding/partners/${conn}/document-intelligence`).set(ops).send({ documentRef: ref });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); await resetIntakeLimits(); ops = await c.as('ops_docintel', { roles: ['ops_admin'] }); });

  it('flag OFF refuses; flag ON by default reads the applicant document with the local engine and is explicit that nothing was verified', async () => {
    const org = `di_org_${uniq()}`; const conn = await connect(org); const doc = await upload(org, `pdoc_${uniq()}`);
    // kiorly.onboarding_document_intelligence is a MODULE flag: ON by default, no gate evidence needed
    expect(await c.flags.evaluate('kiorly.onboarding_document_intelligence', { market: 'EG' })).toMatchObject({ effective: true, reason: 'ON' });
    await c.flags.setValue('admin', { key: 'kiorly.onboarding_document_intelligence', scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1' });
    expect((await read(conn.id, doc).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.onboarding_document_intelligence' });
    await c.flags.setValue('admin', { key: 'kiorly.onboarding_document_intelligence', scope: 'GLOBAL', value: 'ON', reason: 'test', ticket: 'T-1' });
    const r = (await read(conn.id, doc).expect(200)).body;
    expect(r).toMatchObject({ advisory: true, decisionRequired: true, humanVerificationRequired: true, source: 'LOCAL', notice: 'docIntel.notice.extractionOnly', statement: { authenticity: 'NOT_ASSESSED', identity: 'NOT_ASSESSED', credential: 'NOT_VERIFIED', approval: 'NOT_DECIDED' } });
    expect(r.analysis.provenance).toMatchObject({ source: 'LOCAL', engineId: 'tesseract', realProviderVerified: false }); expect(r.analysis.tamperChecks).toBe('NOT_PERFORMED');
    expect(r.analysis.classification).toMatchObject({ kind: 'PROFESSIONAL_LICENCE', matchesDeclared: true }); expect(r.analysis.fields.map((f: { name: string; value: string; verified: boolean }) => [f.name, f.value, f.verified])).toEqual(expect.arrayContaining([['full_name', X.name, false], ['document_number', X.number, false], ['expiry_date', X.expiry, false]]));
    expect(r.analysis.route).toBe('HUMAN_CONFIRM');
  });

  it('keeps extracted values out of the clear: the connection record holds an encrypted blob and non-personal metadata; audit lines carry ids and codes only', async () => {
    const org = `di_org_${uniq()}`; const conn = await connect(org); const doc = await upload(org, `pdoc_${uniq()}`);
    await read(conn.id, doc).expect(200);
    const row = await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id: conn.id } }); const raw = JSON.stringify(row.verification);
    expect(raw).not.toMatch(X.pat); expect(raw).toMatch(/blobEnc/);
    expect((row.readiness as Record<string, unknown>).documentIntelligence).toBeUndefined();
    const audits = await c.prisma.auditLog.findMany({ where: { resourceId: conn.id } }); expect(audits.some((a) => a.action === 'partner_onboarding.document_read')).toBe(true); expect(JSON.stringify(audits)).not.toMatch(X.pat);
    const view = (await c.http().get(`/api/v1/admin/onboarding/partners/${conn.id}`).set(ops).expect(200)).body; expect(JSON.stringify(view)).not.toMatch(X.pat); expect(view.verification.documentIntelligence).toMatchObject({ source: 'LOCAL', reviewState: 'PENDING_REVIEW' });
  });

  it('tenancy and integrity: another organisation\'s document, an unscanned document and a tampered object are all refused', async () => {
    const orgA = `di_org_${uniq()}`; const orgB = `di_org_${uniq()}`; const a = await connect(orgA); await connect(orgB);
    const docB = await upload(orgB, `pdoc_${uniq()}`); expect((await read(a.id, docB).expect(404)).body.code).toBe('DOCUMENT_NOT_FOUND'); expect((await read(a.id, 'pdoc_missing').expect(404)).body.code).toBe('DOCUMENT_NOT_FOUND');
    const unscanned = await upload(orgA, `pdoc_${uniq()}`, { scan: 'UNKNOWN' }); expect((await read(a.id, unscanned).expect(409)).body.code).toBe('DOCUMENT_NOT_SCANNED_CLEAN');
    const tampered = await upload(orgA, `pdoc_${uniq()}`, { sha: 'f'.repeat(64) }); expect((await read(a.id, tampered).expect(409)).body.code).toBe('DOCUMENT_INTEGRITY_FAILED');
  });

  it('review queue, a person\'s correction beside the machine value, and the retention purge', async () => {
    const org = `di_org_${uniq()}`; const conn = await connect(org); const doc = await upload(org, `pdoc_${uniq()}`);
    const r = (await read(conn.id, doc).expect(200)).body; const q = (await c.http().get('/api/v1/admin/onboarding/partners/document-review-queue').set(ops).expect(200)).body;
    expect(q).toEqual([expect.objectContaining({ connectionId: conn.id, documents: [expect.objectContaining({ documentId: doc, mode: 'LOCAL' })] })]); expect(JSON.stringify(q)).not.toMatch(X.pat);
    const decisions = r.analysis.fields.map((f: { name: string }) => (f.name === 'document_number' ? { action: 'CORRECT', field: f.name, value: 'ML-000001', reason: 'digit misread against the page' } : { action: 'CONFIRM', field: f.name }));
    const bad = await c.http().post(`/api/v1/admin/onboarding/partners/${conn.id}/document-intelligence/${doc}/review`).set(ops).send({ decisions: [{ action: 'CORRECT', field: 'full_name', value: 'X' }] }).expect(422); expect(bad.body.code).toBe('INVALID_REVIEW');
    const ok = (await c.http().post(`/api/v1/admin/onboarding/partners/${conn.id}/document-intelligence/${doc}/review`).set(ops).send({ decisions }).expect(200)).body;
    expect(ok.review.state).toBe('CORRECTED'); expect(ok.review.fields.find((f: { name: string }) => f.name === 'document_number')).toMatchObject({ machineValue: X.number, reviewedValue: 'ML-000001', effectiveValue: 'ML-000001' });
    expect((await c.http().get('/api/v1/admin/onboarding/partners/document-review-queue').set(ops).expect(200)).body).toEqual([]);
    const got = (await c.http().get(`/api/v1/admin/onboarding/partners/${conn.id}/document-intelligence/${doc}`).set(ops).expect(200)).body; expect(got.review.history).toHaveLength(decisions.length);
    // retention: the encrypted values go, the metadata stays
    const row = await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id: conn.id } }); const v = row.verification as { docIntel: { docs: Record<string, { meta: { retainUntil: string } }> } };
    v.docIntel.docs[doc]!.meta.retainUntil = new Date(Date.now() - 1000).toISOString(); await c.prisma.partnerConnection.update({ where: { id: conn.id }, data: { verification: v as never } });
    const { DocumentIntelService } = await import('../src/document-intel/document-intel-public'); expect(await c.app.get(DocumentIntelService).purgeExpired()).toEqual({ connections: 1, documents: 1 });
    expect((await c.http().get(`/api/v1/admin/onboarding/partners/${conn.id}/document-intelligence/${doc}`).set(ops).expect(200)).body).toMatchObject({ purged: true });
  });
});
