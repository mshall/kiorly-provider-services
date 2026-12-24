import { STORAGE, type StorageAdapter } from '@kiorly/platform/common/storage';
import { ApplicantRetentionService } from '../src/applicant-portal/applicant-retention';
import { createCtx, TestCtx } from './harness';

/** Applicant retention and deletion (W345): withdrawal deletes uploads at once; an abandoned draft and a long-closed draft are purged by the sweep; a submitted application is never touched. Synthetic only. */
const B = '/api/v1/applicant';
const pdf = (x = '') => Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n${x}\n%%EOF`).toString('base64');
const NURSE = { market: 'EG', providerType: 'PROFESSIONAL', organizationType: 'INDEPENDENT_PROFESSIONAL', verticals: ['NURSE'], mode: 'B' };
const NURSE_ANSWERS = { practice_name_ar: 'منى عادل', governorate: 'CAIRO', city: 'Maadi', professional_licence_number: 'N-12345', professional_licence_expiry: '2031-05-01', syndicate_number: '778899' };
const DAY = 86_400_000;

describe('applicant retention (W345)', () => {
  let c: TestCtx; let mona: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    mona = await c.as('sub_mona', { email: 'mona@example.test', emailVerified: true });
    const admin = await c.as('adm_gate', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/admin/flags/kiorly.provider_applicant_portal/gate').set(admin).send({ gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  });
  /** An applicant with the application created and one document uploaded. */
  const withDoc = async () => {
    const d = (await c.http().post(`${B}/drafts`).set(mona).send({ locale: 'ar' }).expect(200)).body;
    let v = (await c.http().put(`${B}/drafts/${d.draftId}`).set(mona).send({ version: d.version, setup: NURSE }).expect(200)).body;
    v = (await c.http().put(`${B}/drafts/${d.draftId}`).set(mona).send({ version: v.version, answers: NURSE_ANSWERS }).expect(200)).body;
    await c.http().post(`${B}/drafts/${d.draftId}/application`).set(mona).expect(200);
    await c.http().post(`${B}/drafts/${d.draftId}/documents`).set(mona).send({ taskKey: 'national_id', fileName: 'id.pdf', mimeType: 'application/pdf', contentBase64: pdf() }).expect(201);
    return d.draftId as string;
  };
  const age = (draftId: string, days: number, closed = false) => c.prisma.$executeRawUnsafe(`UPDATE "ProviderApplicantDraft" SET "updatedAt" = $1${closed ? ', "closedAt" = $1' : ''} WHERE "id" = $2`, new Date(Date.now() - days * DAY), draftId);
  const stored = async (key: string) => (c.app.get(STORAGE) as StorageAdapter).get(key).then(() => true, () => false);

  it('withdrawal deletes the uploaded documents (storage object and row) and audits the count only', async () => {
    const id = await withDoc(); const doc = await c.prisma.providerApplicantDocument.findFirstOrThrow();
    expect(await stored(doc.storageKey)).toBe(true);
    await c.http().post(`${B}/drafts/${id}/withdraw`).set(mona).send({ confirm: true }).expect(200);
    expect(await c.prisma.providerApplicantDocument.count()).toBe(0);
    expect(await stored(doc.storageKey)).toBe(false);
    const row = await c.prisma.auditLog.findFirstOrThrow({ where: { action: 'applicant.withdrawn', resourceId: id } });
    expect(row.metadata).toMatchObject({ documentsDeleted: 1 });
  });

  it('an abandoned draft (never submitted, untouched past the window) is closed and its documents and answers deleted; a recent one is kept', async () => {
    const id = await withDoc(); const doc = await c.prisma.providerApplicantDocument.findFirstOrThrow();
    const sweep = c.get(ApplicantRetentionService);
    expect(await sweep.run()).toMatchObject({ abandoned: 0, documentsDeleted: 0 }); // fresh: nothing
    await age(id, 91);
    expect(await sweep.run()).toMatchObject({ abandoned: 1, documentsDeleted: 1 });
    const draft = await c.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { id } });
    expect(draft.closedAt).not.toBeNull(); expect(draft.answers).toEqual({});
    expect(await c.prisma.providerApplicantDocument.count()).toBe(0); expect(await stored(doc.storageKey)).toBe(false);
    expect(await sweep.run()).toMatchObject({ abandoned: 0, closedPurged: 0 }); // idempotent
    const audit = await c.prisma.auditLog.findFirstOrThrow({ where: { action: 'applicant.retention_purged', resourceId: id } });
    expect(audit).toMatchObject({ actor: 'system:retention', metadata: { reason: 'abandoned', documents: 1 } });
  });

  it('a draft that was closed long enough ago keeps nothing; a submitted application is never an abandoned draft', async () => {
    const id = await withDoc();
    await c.http().post(`${B}/drafts/${id}/withdraw`).set(mona).send({ confirm: true }).expect(200);
    await c.prisma.providerApplicantDocument.create({ data: { id: 'pdoc_left', draftId: id, taskKey: 'national_id', storageKey: 'applicant/left', fileName: 'x.pdf', mimeType: 'application/pdf', sizeBytes: 1, sha256: 'x', scanVerdict: 'CLEAN', uploadedBy: 'sub_mona' } }); // a leftover the withdrawal missed
    const sweep = c.get(ApplicantRetentionService);
    await age(id, 30, true); expect(await sweep.run()).toMatchObject({ closedPurged: 0 }); // closed 30 days ago: still within the window
    await age(id, 100, true); expect(await sweep.run()).toMatchObject({ closedPurged: 1, documentsDeleted: 1 });
    expect(await c.prisma.providerApplicantDocument.count()).toBe(0);
    // an application Kiorly already holds (submitted) is not swept even when the draft is old
    const live = (await c.http().post(`${B}/drafts`).set(mona).send({ locale: 'ar' }).expect(200)).body.draftId as string;
    const app = await c.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { id: live } });
    await c.prisma.providerApplicantDraft.update({ where: { id: live }, data: { applicationId: 'pap_submitted' } });
    await c.prisma.providerApplication.create({ data: { id: 'pap_submitted', orgRef: app.orgRef, countryCode: 'EG', verticalsKey: 'NURSE', status: 'SUBMITTED', record: {}, revision: 0, verificationMode: 'A', createdBy: 'sub_mona' } as never });
    await age(live, 400);
    const r = await sweep.run();
    expect(r.abandoned).toBe(0);
    expect((await c.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { id: live } })).closedAt).toBeNull();
  });
});
