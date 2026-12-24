import { createCtx, TestCtx } from './harness';
import { startFakeClamd, type FakeClamd } from '../src/applicant-portal/fake-clamd';

/**
 * OB-14 applicant portal hardening (W345): the local scanner on the wire (a synthetic clamd, fail closed), content bounds, per-person rate limits,
 * applicant isolation (read, write, upload, submit, withdraw, assist codes), audit metadata free of file names and content. Private database, synthetic
 * applicants and files only: no real documents, no real malware (the harmless EICAR test string), no real ClamAV.
 */
const B = '/api/v1/applicant';
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const pdf = (extra = '') => Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n${extra}\n%%EOF`).toString('base64');
const png = (w = 100, h = 100) => { const b = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a', 'hex').copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b.toString('base64'); };
const NURSE = { market: 'EG', providerType: 'PROFESSIONAL', organizationType: 'INDEPENDENT_PROFESSIONAL', verticals: ['NURSE'], mode: 'B' };
const NURSE_ANSWERS = { practice_name_ar: 'منى عادل', governorate: 'CAIRO', city: 'Maadi', professional_licence_number: 'N-12345', professional_licence_expiry: '2031-05-01', syndicate_number: '778899' };

describe('applicant portal hardening (W345)', () => {
  let c: TestCtx; let clamd: FakeClamd; let mona: { Authorization: string }; let other: { Authorization: string }; let ops: { Authorization: string }; let support: { Authorization: string };
  const env = { ...process.env };
  beforeAll(async () => {
    clamd = await startFakeClamd();
    process.env.APPLICANT_MALWARE_SCANNER = 'clamd'; process.env.APPLICANT_CLAMD_HOST = '127.0.0.1'; process.env.APPLICANT_CLAMD_PORT = String(clamd.port); process.env.APPLICANT_CLAMD_TIMEOUT_MS = '1500';
    c = await createCtx();
  });
  afterAll(async () => { await c.close(); await clamd.close().catch(() => undefined); for (const k of ['APPLICANT_MALWARE_SCANNER', 'APPLICANT_CLAMD_HOST', 'APPLICANT_CLAMD_PORT', 'APPLICANT_CLAMD_TIMEOUT_MS']) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } });
  beforeEach(async () => {
    await c.reset();
    mona = await c.as('sub_mona', { email: 'mona@example.test', emailVerified: true });
    other = await c.as('sub_other', { email: 'other@example.test', emailVerified: true });
    ops = await c.as('ops_ob', { roles: ['ops_admin'] });
    support = await c.as('sup_1', { roles: ['support'] });
    const admin = await c.as('adm_gate', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/admin/flags/kiorly.provider_applicant_portal/gate').set(admin).send({ gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  });

  const start = async (who = mona, locale = 'ar') => (await c.http().post(`${B}/drafts`).set(who).send({ locale }).expect(200)).body;
  const save = (id: string, body: object, who = mona) => c.http().put(`${B}/drafts/${id}`).set(who).send(body);
  const upload = (id: string, taskKey: string, content = pdf(), o: { fileName?: string; mimeType?: string; who?: typeof mona } = {}) =>
    c.http().post(`${B}/drafts/${id}/documents`).set(o.who ?? mona).send({ taskKey, fileName: o.fileName ?? `${taskKey}.pdf`, mimeType: o.mimeType ?? 'application/pdf', contentBase64: content });
  const ready = async (who = mona) => {
    const d = await start(who);
    let v = (await save(d.draftId, { version: d.version, setup: NURSE }, who).expect(200)).body;
    v = (await save(d.draftId, { version: v.version, answers: NURSE_ANSWERS }, who).expect(200)).body;
    return (await c.http().post(`${B}/drafts/${d.draftId}/application`).set(who).expect(200)).body;
  };

  it('the scanner is on the wire: clean files are stored and the EICAR test file is refused', async () => {
    const id = (await ready()).draftId;
    const before = clamd.scans;
    await upload(id, 'national_id', png(), { fileName: 'id.png', mimeType: 'image/png' }).expect(201);
    expect(clamd.scans).toBe(before + 1);
    expect((await upload(id, 'bank_proof', pdf(EICAR)).expect(422)).body.code).toBe('FILE_REJECTED_BY_SCAN');
    expect(await c.prisma.providerApplicantDocument.count()).toBe(1);
  });

  it('content bounds run before the scan: an image bomb header, PDF active content and a script hidden in an image are refused and nothing is stored', async () => {
    const id = (await ready()).draftId;
    const scans = clamd.scans;
    expect((await upload(id, 'national_id', png(60000, 60000), { fileName: 'id.png', mimeType: 'image/png' }).expect(413)).body.code).toBe('FILE_IMAGE_TOO_LARGE');
    expect((await upload(id, 'national_id', pdf('<</S/JavaScript/JS(app.alert(1))>>')).expect(422)).body.code).toBe('FILE_ACTIVE_CONTENT');
    const poly = Buffer.concat([Buffer.from(png(), 'base64'), Buffer.from('<script>alert(1)</script>')]).toString('base64');
    expect((await upload(id, 'national_id', poly, { fileName: 'id.png', mimeType: 'image/png' }).expect(422)).body.code).toBe('FILE_POLYGLOT');
    expect((await upload(id, 'national_id', Buffer.from('%PDF-1.4 cut off').toString('base64')).expect(422)).body.code).toBe('FILE_MALFORMED');
    expect((await upload(id, 'national_id', '').expect(400)).body.code).toBeDefined(); // zero bytes
    expect(await c.prisma.providerApplicantDocument.count()).toBe(0);
    expect(clamd.scans).toBe(scans); // refused before any byte reached the scanner
  });

  it('isolation: another applicant cannot read, write, upload to, submit, withdraw or issue an assist code for a draft; every probe answers the same 404', async () => {
    const v = await ready(); const id = v.draftId;
    await upload(id, 'national_id', png(), { fileName: 'id.png', mimeType: 'image/png' }).expect(201);
    const doc = await c.prisma.providerApplicantDocument.findFirstOrThrow();
    const probes = [
      c.http().get(`${B}/drafts/${id}`).set(other), c.http().get(`${B}/drafts/${id}/documents/${doc.id}`).set(other),
      save(id, { version: 1, answers: { city: 'X' } }, other), upload(id, 'bank_proof', pdf(), { who: other }),
      c.http().post(`${B}/drafts/${id}/submit`).set(other).send({ declaration: true }), c.http().post(`${B}/drafts/${id}/withdraw`).set(other).send({ confirm: true }),
      c.http().post(`${B}/drafts/${id}/assist-codes`).set(other).send({}), c.http().post(`${B}/drafts/${id}/consultant`).set(other).send({ message: 'hi' }),
    ];
    for (const p of probes) { const r = await p; expect([r.status, r.body.code]).toEqual([404, 'APPLICANT_DRAFT_NOT_FOUND']); }
    await c.http().get(`${B}/drafts/pad_does_not_exist`).set(other).expect(404); // same answer for an id that does not exist
    // their own portal never shows the foreign draft or document
    expect((await c.http().get(`${B}/me`).set(other).expect(200)).body.draft).toBeNull();
    expect(await c.prisma.providerApplicantDocument.count()).toBe(1);
    // an assistant without a grant, and a grant for another draft, get nothing either
    const second = await ready(other);
    await c.http().get(`${B}/drafts/${id}`).set(support).set('X-Kiorly-Assist', 'pas_none').expect(404);
    const code = (await c.http().post(`${B}/drafts/${second.draftId}/assist-codes`).set(other).send({}).expect(201)).body.code;
    const grant = (await c.http().post(`${B}/assist/redeem`).set(support).send({ code }).expect(200)).body;
    await c.http().get(`${B}/drafts/${id}`).set(support).set('X-Kiorly-Assist', grant.assistId).expect(404); // the grant is for the other draft only
    await c.http().get(`${B}/drafts/${second.draftId}`).set(support).set('X-Kiorly-Assist', grant.assistId).expect(200);
  });

  it('rate limits: guessing assist codes and flooding starts or uploads is refused with 429 RATE_LIMITED, per person', async () => {
    for (let i = 0; i < 10; i++) await c.http().post(`${B}/assist/redeem`).set(support).send({ code: 'AAAAAAAA' }).expect(404);
    const r = await c.http().post(`${B}/assist/redeem`).set(support).send({ code: 'AAAAAAAA' }).expect(429);
    expect(r.body).toMatchObject({ code: 'RATE_LIMITED', retryAfterSec: expect.any(Number) });
    const id = (await ready()).draftId;
    for (let i = 0; i < 30; i++) await upload(id, 'pharmacy_licence', pdf(String(i))).expect(404);
    expect((await upload(id, 'pharmacy_licence', pdf('x')).expect(429)).body.code).toBe('RATE_LIMITED');
    await c.http().get(`${B}/me`).set(mona).expect(200); // other buckets of the same person still work
    expect((await upload(id, 'national_id', png(), { who: other, fileName: 'a.png', mimeType: 'image/png' })).status).toBe(404); // another person is not limited by mona
  });

  it('the four platform languages are accepted for the draft locale; an unknown one is refused', async () => {
    for (const l of ['fr', 'es', 'en']) { const who = await c.as(`sub_${l}`, { email: `${l}@example.test`, emailVerified: true }); const d = await start(who, l); expect((await c.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { id: d.draftId } })).locale).toBe(l); }
    await c.http().post(`${B}/drafts`).set(mona).send({ locale: 'de' }).expect(400);
  });

  it('audit rows carry ids and counts only: no file name, no document content, no answers', async () => {
    const id = (await ready()).draftId;
    await upload(id, 'national_id', png(), { fileName: 'منى-عادل-passport-scan.png', mimeType: 'image/png' }).expect(201);
    const rows = await c.prisma.auditLog.findMany({ where: { resource: 'ProviderApplicantDraft', resourceId: id } });
    expect(rows.length).toBeGreaterThan(2);
    const text = JSON.stringify(rows.map((r) => [r.action, r.metadata]));
    for (const secret of ['passport-scan', 'منى', 'N-12345', '778899', 'Maadi', 'mona@example.test']) expect(text).not.toContain(secret);
    expect(text).toContain('document_uploaded');
  });
  it('a scanner outage refuses every upload and stores nothing (fail closed)', async () => {
    const id = (await ready()).draftId;
    await upload(id, 'national_id', png(), { fileName: 'id.png', mimeType: 'image/png' }).expect(201);
    await clamd.close(); // nothing listens on the scanner port any more
    const r = await upload(id, 'bank_proof', pdf('second')).expect(503);
    expect(r.body.code).toBe('SCAN_UNAVAILABLE');
    expect(await c.prisma.providerApplicantDocument.count()).toBe(1);
  });
});
