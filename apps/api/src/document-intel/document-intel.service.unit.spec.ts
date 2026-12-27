import { createHash } from 'node:crypto';
import { documentEngine as de } from '@kiorly/engines';
import { DocumentIntelService, EXTRACTION_STATEMENT } from './document-intel.service';
import { docIntelConfig } from './doc-intel-config';

process.env.FIELD_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const BYTES = Buffer.from('synthetic image bytes (not a real document)');
const line = (t: string, c = 92): de.OcrLine => ({ text: t, confidence: c, words: t.split(' ').map((w) => ({ text: w, confidence: c })) });
const OCR = (mode: de.EngineMode = 'LOCAL'): de.OcrResult => ({ engineId: 'fake-local', engineVersion: '9', mode, languages: ['en'], pages: 1, imageWidth: 1600, durationMs: 3, lines: ['MEDICAL PRACTICE LICENCE', 'Full name: Daniel Hartwell', 'Number: ML-551259', 'Issue date: 2021-09-21', 'Expiry date: 2027-09-21'].map((t) => line(t)) });
const engine = (mode: de.EngineMode = 'LOCAL', o: Partial<de.DocumentEnginePort> = {}): de.DocumentEnginePort => ({ info: { id: `fake-${mode}`, version: '9', mode, languages: de.LANGS, residency: 'IN_PROCESS_HOST', mimeTypes: ['image/jpeg'] }, health: async () => ({ ok: true }), recognise: async () => OCR(mode), ...o });

function world(over: { doc?: Record<string, unknown> | null; draftOrg?: string; engines?: de.DocumentEnginePort[]; env?: Record<string, string> } = {}) {
  const conn = { id: 'pc_1', orgRef: 'kxo_a', verification: {} as unknown };
  const doc = over.doc === null ? null : { id: 'pdoc_1', draftId: 'pad_1', taskKey: 'professional_licence', storageKey: 'applicant/pad_1/pdoc_1', mimeType: 'image/jpeg', sha256: sha(BYTES), scanVerdict: 'CLEAN', supersededAt: null, ...(over.doc ?? {}) };
  const audits: Array<Record<string, unknown>> = [];
  const prisma = {
    providerApplicantDocument: { findFirst: async () => doc },
    providerApplicantDraft: { findUnique: async () => ({ id: 'pad_1', orgRef: over.draftOrg ?? 'kxo_a' }) },
    partnerConnection: {
      update: async ({ data }: { data: { verification: unknown } }) => { conn.verification = JSON.parse(JSON.stringify(data.verification)); return conn; },
      findMany: async ({ where }: { where: { verification: { path: string[] } } }) => [conn].filter((c) => (c.verification as Record<string, unknown>)[where.verification.path[0]!] === true).map((c) => ({ ...c, name: 'Synthetic Clinic', kind: 'CLINIC', market: 'EG', updatedAt: new Date() })),
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { audits.push(data); return data; } },
  };
  const storage = { mode: 'local' as const, get: async () => BYTES, put: async () => undefined, delete: async () => undefined };
  const svc = new DocumentIntelService(prisma as never, storage as never, over.engines ?? [engine()], docIntelConfig({ KX_ENV: 'test', ...(over.env ?? {}) } as never));
  return { svc, conn, audits };
}
const run = async (w: ReturnType<typeof world>) => w.svc.analyse('ops_1', w.conn, 'pdoc_1', await w.svc.requireEngine());

describe('DocumentIntelService.analyse', () => {
  it('reads the document, stores the values encrypted, keeps personal data out of the clear record and says what it did not assess', async () => {
    const w = world(); const r = await run(w);
    expect(r.advisory).toBe(true); expect(r.decisionRequired).toBe(true); expect(r.statement).toEqual(EXTRACTION_STATEMENT); expect(r.statement.authenticity).toBe('NOT_ASSESSED'); expect(r.source).toBe('LOCAL');
    expect((r as { analysis: de.EngineAnalysis }).analysis.fields.find((f) => f.name === 'full_name')?.value).toBe('Daniel Hartwell');
    const stored = JSON.stringify(w.conn.verification); expect(stored).not.toMatch(/Hartwell|ML-551259|2027-09-21/);
    expect((w.conn.verification as { docIntelPending: boolean }).docIntelPending).toBe(true);
    expect(w.audits[0]).toMatchObject({ action: 'partner_onboarding.document_read', resource: 'PartnerConnection', resourceId: 'pc_1' }); expect(JSON.stringify(w.audits)).not.toMatch(/Hartwell|ML-551259/);
  });
  it('answers 404 for a missing document and for another organisation\'s document (no existence leak)', async () => {
    await expect(run(world({ doc: null }))).rejects.toMatchObject({ status: 404, code: 'DOCUMENT_NOT_FOUND' });
    await expect(run(world({ draftOrg: 'kxo_other' }))).rejects.toMatchObject({ status: 404, code: 'DOCUMENT_NOT_FOUND' });
  });
  it('refuses a document that was not scanned clean, and one whose stored bytes no longer match the recorded hash', async () => {
    await expect(run(world({ doc: { scanVerdict: 'UNKNOWN' } }))).rejects.toMatchObject({ status: 409, code: 'DOCUMENT_NOT_SCANNED_CLEAN' });
    await expect(run(world({ doc: { sha256: 'f'.repeat(64) } }))).rejects.toMatchObject({ status: 409, code: 'DOCUMENT_INTEGRITY_FAILED' });
  });
  it('maps an unreadable file type and an engine failure to explicit answers, never to a made-up read', async () => {
    const unsupported = engine('LOCAL', { recognise: async (i) => { throw new de.EngineUnsupported(i.mimeType); } });
    await expect(run(world({ engines: [unsupported] }))).rejects.toMatchObject({ status: 422, code: 'DOCUMENT_TYPE_NOT_READABLE' });
    const broken = engine('LOCAL', { recognise: async () => { throw new Error('spawn failed'); } });
    await expect(run(world({ engines: [broken] }))).rejects.toMatchObject({ status: 409, code: 'DOC_INTEL_ENGINE_FAILED' });
  });
});

const reason = async (p: Promise<unknown>) => { try { await p; return 'NO_ERROR'; } catch (e) { return `${(e as { status: number }).status} ${(e as { code: string }).code} ${((e as { getResponse(): { reason?: string } }).getResponse().reason ?? '')}`.trim(); } };
describe('engine availability', () => {
  it('is an explicit 409 DOC_INTEL_UNAVAILABLE with a reason when nothing is configured, unhealthy, or only the fixture exists in production', async () => {
    expect(await reason(world({ engines: [] }).svc.requireEngine())).toBe('409 DOC_INTEL_UNAVAILABLE NO_ENGINE_CONFIGURED');
    expect(await reason(world({ engines: [engine('LOCAL', { health: async () => ({ ok: false }) })] }).svc.requireEngine())).toBe('409 DOC_INTEL_UNAVAILABLE ENGINE_UNHEALTHY');
    expect(await reason(world({ engines: [engine('FIXTURE')], env: { KX_ENV: 'prod', KX_DOC_INTEL_MODE: 'fixture' } }).svc.requireEngine())).toBe('409 DOC_INTEL_UNAVAILABLE FIXTURE_NOT_ALLOWED');
    expect(await reason(world({ engines: [engine('FIXTURE')] }).svc.requireEngine())).toBe('409 DOC_INTEL_UNAVAILABLE FIXTURE_NOT_ALLOWED');
  });
  it('uses the fixture only outside production when asked, and prefers a real engine when both exist', async () => {
    expect((await world({ engines: [engine('FIXTURE')], env: { KX_DOC_INTEL_MODE: 'fixture' } }).svc.requireEngine()).info.mode).toBe('FIXTURE');
    expect((await world({ engines: [engine('FIXTURE'), engine('LOCAL')], env: { KX_DOC_INTEL_MODE: 'fixture' } }).svc.requireEngine()).info.mode).toBe('LOCAL');
  });
  it('a FIXTURE read keeps its label: source FIXTURE and the fixture notice, never the read notice', async () => {
    const w = world({ engines: [engine('FIXTURE')], env: { KX_DOC_INTEL_MODE: 'fixture' } }); const r = await run(w);
    expect(r.source).toBe('FIXTURE'); expect(r.notice).toBe(de.NOTICE_KEYS.fixture); expect((r as { analysis: de.EngineAnalysis }).analysis.provenance.source).toBe('FIXTURE');
  });
});

describe('review, queue and retention', () => {
  it('a person confirms one field and corrects another; the machine value stays beside the correction; the queue empties', async () => {
    const w = world(); await run(w); expect((await w.svc.queue())[0]?.documents[0]?.documentId).toBe('pdoc_1');
    const names = (await w.svc.get(w.conn, 'pdoc_1') as unknown as { review: { fields: Array<{ name: string }> } }).review.fields.map((f) => f.name);
    const decisions: de.ReviewDecision[] = names.map((n) => (n === 'document_number' ? { action: 'CORRECT', field: n as de.FieldName, value: 'ML-551258', reason: 'digit misread' } : { action: 'CONFIRM', field: n as de.FieldName }));
    const r = await w.svc.review('ops_2', w.conn, 'pdoc_1', decisions) as unknown as { review: { state: string; fields: Array<{ name: string; machineValue: string; effectiveValue: string }> }; meta: { reviewedBy: string } };
    expect(r.review.state).toBe('CORRECTED'); const f = r.review.fields.find((x) => x.name === 'document_number')!; expect([f.machineValue, f.effectiveValue]).toEqual(['ML-551259', 'ML-551258']); expect(r.meta.reviewedBy).toBe('ops_2');
    expect(await w.svc.queue()).toEqual([]); expect(w.audits.map((a) => a.action)).toContain('partner_onboarding.document_review'); expect(JSON.stringify(w.conn.verification)).not.toMatch(/ML-55125/);
  });
  it('rejects an empty review, a correction without a reason, and a review of an unread document', async () => {
    const w = world(); await expect(w.svc.review('o', w.conn, 'pdoc_1', [{ action: 'CONFIRM', field: 'full_name' }])).rejects.toMatchObject({ code: 'DOCUMENT_ANALYSIS_NOT_FOUND' });
    await run(w); await expect(w.svc.review('o', w.conn, 'pdoc_1', [])).rejects.toMatchObject({ code: 'REVIEW_DECISIONS_REQUIRED' });
    await expect(w.svc.review('o', w.conn, 'pdoc_1', [{ action: 'CORRECT', field: 'full_name', value: 'X' }])).rejects.toMatchObject({ status: 422, code: 'INVALID_REVIEW' });
  });
  it('purges the encrypted values after the retention date, keeps the non-personal metadata, and is idempotent', async () => {
    const w = world({ env: { KX_DOC_INTEL_RETENTION_DAYS: '30' } }); await run(w);
    expect(await w.svc.purgeExpired(new Date(Date.now() + 10 * 86_400_000))).toEqual({ connections: 0, documents: 0 });
    expect(await w.svc.purgeExpired(new Date(Date.now() + 31 * 86_400_000))).toEqual({ connections: 1, documents: 1 });
    expect(await w.svc.purgeExpired(new Date(Date.now() + 40 * 86_400_000))).toEqual({ connections: 0, documents: 0 });
    const v = w.conn.verification as { docIntel: { docs: Record<string, { blobEnc: unknown; meta: { purgedAt?: string; kind: string } }> }; docIntelPending: boolean };
    expect(v.docIntel.docs.pdoc_1!.blobEnc).toBeNull(); expect(v.docIntel.docs.pdoc_1!.meta.purgedAt).toBeDefined(); expect(v.docIntel.docs.pdoc_1!.meta.kind).toBe('PROFESSIONAL_LICENCE'); expect(v.docIntelPending).toBe(false);
    expect(await w.svc.get(w.conn, 'pdoc_1')).toMatchObject({ purged: true });
    await expect(w.svc.review('o', w.conn, 'pdoc_1', [{ action: 'CONFIRM', field: 'full_name' }])).rejects.toMatchObject({ code: 'DOCUMENT_ANALYSIS_PURGED' });
  });
});
