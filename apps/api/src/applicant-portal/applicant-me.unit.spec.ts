import { ApplicantMeService } from './applicant-me.service';
import { ApplicantMeController } from './applicant-me.controller';
import { APPLICANT_PORTAL_FLAG } from './applicant-portal.service';

/** F-02: `/me/provider-applications` is a thin adapter; ownership comes from the signed-in person's open portal draft. */
const ME = { sub: 'sub_me' } as never;
const OTHER = { sub: 'sub_other' } as never;
const app = (over: Record<string, unknown> = {}) => ({ applicationId: 'pap_1', market: 'EG', tasks: [{ taskKey: 'national_id', evidenceRefs: [] as string[] }], ...over });

function build(opts: { flagOn?: boolean } = {}) {
  const drafts = [{ id: 'dr_1', sub: 'sub_me', applicationId: 'pap_1', closedAt: null as Date | null, createdAt: new Date(2) }, { id: 'dr_0', sub: 'sub_me', applicationId: 'pap_0', closedAt: new Date(), createdAt: new Date(1) }];
  const docs = [{ id: 'pdoc_1', draftId: 'dr_1', taskKey: 'national_id', supersededAt: null, createdAt: new Date() }, { id: 'pdoc_x', draftId: 'dr_foreign', taskKey: 'national_id', supersededAt: null, createdAt: new Date() }];
  const calls = { attach: [] as unknown[][], upload: [] as unknown[][], flag: [] as unknown[][] };
  const prisma = {
    providerApplicantDraft: {
      findFirst: async ({ where }: { where: { sub: string; applicationId: string; closedAt: null } }) => drafts.find((d) => d.sub === where.sub && d.applicationId === where.applicationId && d.closedAt === null) ?? null,
      findMany: async ({ where }: { where: { sub: string } }) => drafts.filter((d) => d.sub === where.sub).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    },
    providerApplicantDocument: { findFirst: async ({ where }: { where: { id?: string; draftId: string; taskKey: string; supersededAt: null } }) => docs.find((d) => (!where.id || d.id === where.id) && d.draftId === where.draftId && d.taskKey === where.taskKey && d.supersededAt === null) ?? null },
  };
  const flags = { assertEnabled: async (...a: unknown[]) => { calls.flag.push(a); if (opts.flagOn === false) throw new Error('FEATURE_DISABLED'); } };
  const apps = {
    get: async (id: string) => app({ applicationId: id }),
    activation: async () => ({ gates: [{ gate: 'REGULATED_CLINICAL', scope: { level: 'ORGANISATION', ref: 'org' }, open: false, blockedBy: ['LICENCE_UNVERIFIED'], evaluatedAt: 'T' }] }),
    attachEvidence: async (...a: unknown[]) => { calls.attach.push(a); return app({ attached: true }); },
  };
  const portal = { upload: async (...a: unknown[]) => { calls.upload.push(a); return {}; } };
  return { svc: new ApplicantMeService(prisma as never, flags as never, apps as never, portal as never), calls };
}
const notFound = async (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ response: expect.objectContaining({ code: 'APPLICATION_NOT_FOUND' }) });

describe('F-02 applicant /me/provider-applications', () => {
  it('uses the portal flag key', () => { expect(APPLICANT_PORTAL_FLAG).toBe('kiorly.provider_applicant_portal'); });

  it('lists only the signed-in person\'s applications, newest first, withdrawn ones included', async () => {
    const { svc } = build();
    expect((await svc.list(ME)).applications.map((a) => a.applicationId)).toEqual(['pap_1', 'pap_0']);
    expect((await svc.list(OTHER)).applications).toEqual([]);
  });

  it('maps gates to the client shape and keeps the engine reason codes', async () => {
    const { svc } = build();
    const r = await svc.gates(ME, 'pap_1');
    expect(r.gates[0]).toMatchObject({ gate: 'REGULATED_CLINICAL', open: false, blockingReasons: ['LICENCE_UNVERIFIED'] });
  });

  it('answers 404 for another person\'s, a closed and an unknown application (no probing)', async () => {
    const { svc } = build();
    await notFound(svc.gates(OTHER, 'pap_1'));
    await notFound(svc.gates(ME, 'pap_0'));
    await notFound(svc.gates(ME, 'pap_nope'));
    await notFound(svc.attachEvidence(OTHER, 'pap_1', 'national_id', 'pdoc_1'));
    await notFound(svc.upload(OTHER, 'pap_1', { taskKey: 'national_id', fileName: 'a.pdf', mimeType: 'application/pdf', contentBase64: 'AA==' }));
  });

  it('fails closed when the portal flag is off, on every route', async () => {
    const { svc, calls } = build({ flagOn: false });
    await expect(svc.list(ME)).rejects.toThrow('FEATURE_DISABLED');
    await expect(svc.gates(ME, 'pap_1')).rejects.toThrow('FEATURE_DISABLED');
    await expect(svc.attachEvidence(ME, 'pap_1', 'national_id', 'pdoc_1')).rejects.toThrow('FEATURE_DISABLED');
    expect(calls.attach).toEqual([]);
    expect(calls.flag.every((a) => a[0] === APPLICANT_PORTAL_FLAG)).toBe(true);
  });

  it('attaches only an own current upload for that task, as PARTNER, passing the idempotency key', async () => {
    const { svc, calls } = build();
    await svc.attachEvidence(ME, 'pap_1', 'national_id', ' pdoc_1 ', 'key-12345678');
    expect(calls.attach).toEqual([['sub_me', 'pap_1', 'national_id', 'pdoc_1', 'key-12345678', 'PARTNER']]);
  });

  it('refuses a foreign file reference, an unknown reference and an empty one without attaching', async () => {
    const { svc, calls } = build();
    await expect(svc.attachEvidence(ME, 'pap_1', 'national_id', 'pdoc_x')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'EVIDENCE_NOT_FOUND' }) });
    await expect(svc.attachEvidence(ME, 'pap_1', 'national_id', 'obj://anything')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'EVIDENCE_NOT_FOUND' }) });
    await expect(svc.attachEvidence(ME, 'pap_1', 'bank_proof', 'pdoc_1')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'EVIDENCE_NOT_FOUND' }) });
    await expect(svc.attachEvidence(ME, 'pap_1', 'national_id', '  ')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'EVIDENCE_REQUIRED' }) });
    expect(calls.attach).toEqual([]);
  });

  it('is idempotent when the task already holds the reference (the portal upload attaches it)', async () => {
    const { svc, calls } = build();
    (svc as unknown as { apps: { get: (id: string) => Promise<unknown> } }).apps.get = async (id: string) => app({ applicationId: id, tasks: [{ taskKey: 'national_id', evidenceRefs: ['pdoc_1'] }] });
    const r = await svc.attachEvidence(ME, 'pap_1', 'national_id', 'pdoc_1');
    expect((r as { applicationId: string }).applicationId).toBe('pap_1');
    expect(calls.attach).toEqual([]);
  });

  it('upload delegates to the portal for the person\'s own draft and returns the evidence reference', async () => {
    const { svc, calls } = build();
    const body = { taskKey: 'national_id', fileName: 'a.pdf', mimeType: 'application/pdf', contentBase64: 'AA==' };
    expect(await svc.upload(ME, 'pap_1', body)).toEqual({ evidenceRef: 'pdoc_1' });
    expect(calls.upload).toEqual([[ME, 'dr_1', body]]);
  });

  it('declares exactly the four applicant routes', () => {
    const proto = ApplicantMeController.prototype as unknown as Record<string, unknown>;
    expect(['list', 'gates', 'upload', 'evidence'].every((k) => typeof proto[k] === 'function')).toBe(true);
    expect(Reflect.getMetadata('path', ApplicantMeController)).toBe('me/provider-applications');
  });
});
