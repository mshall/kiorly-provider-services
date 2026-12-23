import 'reflect-metadata';
import { createCtx, TestCtx } from '../harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { ProfessionalCalendarService, ProfessionalFinanceService } from '../../src/professional/professional-public';

/**
 * Independent qualification, Universal Identity Framework V1.0 (PART 27), scenarios the owners' suites do not cover.
 * `[I-nnn]` in a test name is the scenario it records. Real database, synthetic data only.
 */
type H = { Authorization: string };
const ID = '/api/v1/identity';
const PRO = '/api/v1/professional';

/** Provider half of qualification q-identity. Two cases that drive marketplace routes (surgical-care cases, procedures: I-005/006/023/024 and I-012/013/076) live in the two-service project. */
describe('qualification: universal identity gaps', () => {
  let c: TestCtx;
  let a: H, b: H, ownerA: H, ownerB: H, doctor: H, stranger: H, patient: H, hpA: H, hpB: H;
  const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
  const get = (h: H, url: string) => c.http().get(url).set(h);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(a).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_IDENTITY_MERGE_ENABLED; await c.close(); });
  beforeEach(async () => {
    await c.reset();
    process.env.KX_IDENTITY_MERGE_ENABLED = 'true';
    a = await mfa('steward_a', ['super_admin', 'ops_admin']); b = await mfa('steward_b', ['super_admin']);
    ownerA = await c.as('sub_owner_a'); ownerB = await c.as('sub_owner_b');
    doctor = await c.as('sub_doc', { roles: ['clinician'] }); stranger = await c.as('sub_stranger'); patient = await c.as('sub_pat');
    hpA = await c.as('sub_hp_a', { roles: ['hospital_partner'] }); hpB = await c.as('sub_hp_b', { roles: ['hospital_partner'] });
    for (const k of ['kiorly.identity_relationships', 'kiorly.professional_workspace', 'kiorly.surgical_care']) await gate(k);
  });

  const practitioner = (over: Record<string, unknown> = {}) => ({ market: 'EG', nameEn: 'Synthetic Doctor', nameAr: 'طبيب تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'DOC-1', accountSub: 'sub_doc', ...over });
  const org = (n: string, over: Record<string, unknown> = {}) => ({ market: 'EG', classifications: ['CLINIC_ORGANIZATION'], legalName: `Synthetic Org ${n}`, legalNameAr: `منظمة ${n}`, registrationAuthority: 'SYN', registrationNumber: n, ...over });
  const createOrg = async (n: string, over: Record<string, unknown> = {}) => (await post(a, `${ID}/organizations`, org(n, over)).expect(201)).body;
  const approve = async (decider: H, r: { id: string; version: number }) => (await post(decider, `${ID}/relationships/${r.id}/decision`, { decision: 'APPROVE', version: r.version }).expect(201)).body;
  /** An operations-verified representative of the organisation, who may invite members. */
  const repOf = async (orgId: string) => {
    const sub = `sub_rep_${orgId}`;
    const r = await post(a, `${ID}/relationships`, { type: 'REPRESENTS', source: { kind: 'ACCOUNT', id: sub }, target: { kind: 'ORGANIZATION', id: orgId }, permissions: ['VIEW_ORG', 'MANAGE_RELATIONSHIPS', 'MANAGE_STAFF'], evidenceRef: 'doc-rep' });
    if (r.status === 201) await approve(b, r.body);
    return c.as(sub);
  };
  const relate = async (type: string, sub: string, orgId: string, permissions: string[] = []) => {
    const body = { type, source: { kind: 'ACCOUNT', id: sub }, target: { kind: 'ORGANIZATION', id: orgId }, permissions, evidenceRef: 'doc-1' };
    // operations verify ownership and representation; for a membership the organisation asks and the person accepts
    if (type !== 'MEMBER_OF') return approve(b, (await post(a, `${ID}/relationships`, body).expect(201)).body);
    return approve(await c.as(sub), (await post(await repOf(orgId), `${ID}/relationships`, body).expect(201)).body);
  };
  const can = async (h: H, permission: string, ctx: Record<string, string>) => (await post(h, `${ID}/authorize`, { permission, ...ctx }).expect(201)).body.allowed as boolean;

  it('[I-001][I-002][I-003][I-004] one verified doctor identity owns two clinics and works at a third without a second identity', async () => {
    const p = (await post(a, `${ID}/practitioners`, practitioner()).expect(201)).body;
    await post(b, `${ID}/records/PRACTITIONER/${p.id}/status`, { status: 'VERIFIED', reason: 'checked' }).expect(201);
    await post(a, `${ID}/practitioners`, practitioner()).expect(409);
    const [one, two, three] = [await createOrg('1'), await createOrg('2'), await createOrg('3')];
    await relate('OWNS', 'sub_doc', one.id);
    await relate('OWNS', 'sub_doc', two.id);
    await relate('MEMBER_OF', 'sub_doc', three.id, ['SCHEDULE']);
    const mine = (await get(doctor, `${ID}/relationships`).expect(200)).body as Array<{ type: string; targetId: string; status: string }>;
    expect(mine.filter((r) => r.type === 'OWNS' && r.status === 'ACTIVE')).toHaveLength(2);
    expect(mine.map((r) => r.targetId)).toContain(three.id);
    expect(await c.prisma.registryPractitioner.count()).toBe(1);
    expect(await can(doctor, 'SCHEDULE', { organizationId: three.id })).toBe(true);
  });



  it('[I-014][I-015][I-016] a new phone keeps the identity; a licence change and a second-country licence stay on one record', async () => {
    const p = (await post(a, `${ID}/practitioners`, practitioner()).expect(201)).body;
    await relate('MEMBER_OF', 'sub_doc', 'org_x', ['SCHEDULE']);
    const newPhone = await c.token({ sub: 'sub_doc', roles: ['clinician'], phone: '+201099999999' });
    expect(await can({ Authorization: `Bearer ${newPhone}` }, 'SCHEDULE', { organizationId: 'org_x' })).toBe(true);
    const reg = (market: string, value: string) => post(a, `${ID}/registrations`, { entityType: 'PRACTITIONER', entityId: p.id, market, authority: `SYN_${market}`, scheme: 'MEDICAL_LICENCE', value });
    const first = (await reg('EG', 'LIC-OLD').expect(201)).body;
    await post(a, `${ID}/registrations/${first.id}/revoke`, { reason: 'replaced' }).expect(201);
    await reg('EG', 'LIC-NEW').expect(201);
    await reg('SA', 'SA-77').expect(201);
    const hit = (await post(a, `${ID}/resolve`, { entityType: 'PRACTITIONER', market: 'SA', authority: 'SYN_SA', value: 'SA-77' }).expect(201)).body;
    expect(hit.matches.map((m: { id: string }) => m.id)).toEqual([p.id]);
    expect(await c.prisma.registryPractitioner.count()).toBe(1);
  });

  it('[I-017][I-018][I-019] a duplicate practitioner is raised, an incorrect pairing can be dismissed and is not raised again', async () => {
    await post(a, `${ID}/practitioners`, practitioner({ accountSub: undefined, licenceAuthority: 'SYN_OLD', licenceNumber: '001' })).expect(201);
    await post(a, `${ID}/practitioners`, practitioner({ accountSub: undefined, licenceNumber: '2' })).expect(201);
    expect((await post(a, `${ID}/governance/duplicates/scan`, { entityType: 'PRACTITIONER' }).expect(201)).body.created).toBe(1);
    const [cand] = (await get(a, `${ID}/governance/duplicates?entityType=PRACTITIONER`).expect(200)).body;
    await post(a, `${ID}/governance/duplicates/${cand.id}/dismiss`, { note: 'two different people' }).expect(201);
    expect((await post(a, `${ID}/governance/duplicates/scan`, { entityType: 'PRACTITIONER' }).expect(201)).body.created).toBe(0);
  });

  it('[I-020][I-021][I-025] practitioner merge and unmerge keep the surgical history on the account', async () => {
    const mk = async (licenceAuthority: string, accountSub?: string) => (await post(a, `${ID}/practitioners`, practitioner({ licenceAuthority, accountSub })).expect(201)).body;
    const source = await mk('SYN_OLD', 'sub_doc');
    const target = await mk('SYN', undefined);
    const history = await c.prisma.surgicalCase.create({ data: { clinicianRef: 'sub_doc', procedureId: 'proc_knee' } });
    const decide = async (kind: string, body: object) => {
      const p = (await post(a, `${ID}/governance/proposals/${kind}`, { reason: 'same person', evidenceRefs: ['doc:licence'], ...body }).expect(201)).body;
      await post(b, `${ID}/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
    };
    await decide('merge', { entityType: 'PRACTITIONER', sourceId: source.id, targetId: target.id });
    expect((await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: history.id } })).clinicianRef).toBe('sub_doc');
    const merge = await c.prisma.identityMergeRecord.findFirstOrThrow();
    await decide('unmerge', { mergeRecordId: merge.id });
    expect((await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { id: source.id } })).accountSub).toBe('sub_doc');
    expect((await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: history.id } })).clinicianRef).toBe('sub_doc');
  });

  it('[I-028][I-029][I-030][I-031][I-033][I-034] branches, several legal entities under one owner, unrelated owners and shared brands stay distinct', async () => {
    const holdco = await createOrg('10', { tradingNames: ['Brand'] });
    const second = await createOrg('20', { tradingNames: ['Brand'] });
    for (const n of ['North', 'South']) await post(a, `${ID}/branches`, { organizationId: holdco.id, market: 'EG', nameEn: `Synthetic ${n}`, nameAr: 'فرع' }).expect(201);
    await relate('OWNS', 'sub_owner_a', holdco.id, ['VIEW_ORG']);
    await relate('OWNS', 'sub_owner_a', second.id, ['VIEW_ORG']);
    expect((await post(a, `${ID}/governance/duplicates/scan`, { entityType: 'ORGANIZATION' }).expect(201)).body.created).toBe(0);
    const f = (await post(a, `${ID}/facilities`, { market: 'EG', kind: 'HOSPITAL', nameEn: 'Synthetic Site', nameAr: 'موقع', licenceAuthority: 'SYN', licenceNumber: 'F-9' }).expect(201)).body;
    // naming or changing an operator is a proposal; nothing changes until a second steward approves it
    const operator = async () => (await get(a, `${ID}/records/FACILITY/${f.id}`).expect(200)).body.record.organizationId as string | null;
    const propose = async (organizationId: string) => (await post(a, `${ID}/facilities/${f.id}/operator`, { organizationId, reason: 'site transfer', evidenceRefs: ['doc:transfer'] }).expect(201)).body;
    const approveIt = (p: { id: string; contentHash: string }) => post(b, `${ID}/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
    const first = await propose(holdco.id);
    expect(await operator()).toBeNull();
    await approveIt(first);
    expect(await operator()).toBe(holdco.id);
    const transfer = await propose(second.id);
    expect(await operator()).toBe(holdco.id);
    await approveIt(transfer);
    expect(await operator()).toBe(second.id);
  });

  it('[I-040] a representative change takes effect at once', async () => {
    const o = await createOrg('1');
    const r1 = await relate('REPRESENTS', 'sub_owner_a', o.id, ['VIEW_ORG', 'MANAGE_RELATIONSHIPS']);
    await post(a, `${ID}/relationships/${r1.id}/status`, { status: 'REVOKED', version: r1.version, reason: 'replaced' }).expect(201);
    await relate('REPRESENTS', 'sub_owner_b', o.id, ['VIEW_ORG', 'MANAGE_RELATIONSHIPS']);
    expect(await can(ownerA, 'MANAGE_RELATIONSHIPS', { organizationId: o.id })).toBe(false);
    expect(await can(ownerB, 'MANAGE_RELATIONSHIPS', { organizationId: o.id })).toBe(true);
  });

  it('[I-041][I-044] a medical tourism company is one canonical organisation however many products map to it', async () => {
    const agency = await createOrg('77', { classifications: ['MEDICAL_TOURISM_COMPANY'] });
    await post(a, `${ID}/organizations`, org('77', { classifications: ['MEDICAL_TOURISM_COMPANY'] })).expect(409);
    for (const [product, localId] of [['KIORLY_CLINIC', 'c-1'], ['KIORLY_LAB', 'l-1'], ['KIORLY_DENTAL', 'd-1']]) await post(a, `${ID}/mappings`, { entityType: 'ORGANIZATION', canonicalId: agency.id, product, localId }).expect(201);
    expect(await c.prisma.masterOrganization.count()).toBe(1);
    expect(await c.prisma.identityMapping.count({ where: { canonicalId: agency.id, status: 'ACTIVE' } })).toBe(3);
  });

  it('[I-072][I-073][I-074][I-075] revoked membership, revoked session, expired token and a foreign organisation are all refused', async () => {
    const m = await relate('MEMBER_OF', 'sub_doc', 'org_a', ['SCHEDULE']);
    expect(await can(doctor, 'SCHEDULE', { organizationId: 'org_a' })).toBe(true);
    expect(await can(doctor, 'SCHEDULE', { organizationId: 'org_b' })).toBe(false);
    await post(a, `${ID}/relationships/${m.id}/status`, { status: 'REVOKED', version: m.version, reason: 'left' }).expect(201);
    expect(await can(doctor, 'SCHEDULE', { organizationId: 'org_a' })).toBe(false);
    const sid = await c.as('sub_doc', { sid: 'sess-1' });
    await get(sid, `${ID}/relationships`).expect(200);
    await c.http().post('/api/v1/auth/backchannel-logout').type('form').send({ logout_token: await c.logoutToken({ sid: 'sess-1', sub: 'sub_doc' }) }).expect(200);
    await get(sid, `${ID}/relationships`).expect(401);
    const { SignJWT, generateKeyPair } = await import('jose');
    const bad = await new SignJWT({ kx_roles: ['patient'] }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setSubject('sub_doc').setExpirationTime(Math.floor(Date.now() / 1000) - 60).sign((await generateKeyPair('RS256')).privateKey);
    await get({ Authorization: `Bearer ${bad}` }, `${ID}/relationships`).expect(401);
  });

  // ───────── scheduling ─────────
  const day = (h: number, m = 0) => new Date(Date.UTC(2027, 5, 7, h, m));
  const surgeonRecord = async () => (await c.prisma.registryPractitioner.create({ data: { accountSub: 'sub_doc', market: 'EG', nameEn: 'Synthetic', nameAr: 'تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'L1', status: 'VERIFIED', createdBy: 'seed', verifiedBy: 'seed2' } })).id;

  it('[I-077][I-078][I-079][I-081][I-082][I-085][I-086] appointments, surgery and telemedicine share one calendar across organisations', async () => {
    const pid = await surgeonRecord();
    const cal = c.get(ProfessionalCalendarService);
    const hold = (ref: string, source: string, category: string, from: number, to: number, org: string) => cal.hold({ practitionerId: pid, source: source as never, sourceRef: ref, category: category as never, orgRef: org, facilityId: org, startsAt: day(from), endsAt: day(to), confirmed: true, actor: 'seed' });
    await hold('a1', 'CLINIC', 'APPOINTMENT', 8, 9, 'clinic_a');
    await hold('b1', 'CLINIC', 'APPOINTMENT', 11, 12, 'clinic_b');
    await hold('s1', 'SURGICAL', 'SURGERY', 14, 16, 'hosp_a');
    for (const [ref, source, cat, from, to, org] of [['x1', 'CLINIC', 'APPOINTMENT', 8, 9, 'clinic_b'], ['x2', 'HOSPITAL', 'APPOINTMENT', 11, 12, 'hosp_a'], ['x3', 'KIORLY', 'TELEMEDICINE', 15, 16, 'tele']] as const) {
      await expect(hold(ref, source, cat, from, to, org)).rejects.toMatchObject({ code: 'PRACTITIONER_NOT_AVAILABLE' });
    }
    await cal.cancel('SURGICAL' as never, 's1');
    await hold('x3b', 'KIORLY', 'TELEMEDICINE', 15, 16, 'tele');
    await hold('a1', 'CLINIC', 'APPOINTMENT', 9, 10, 'clinic_a'); // reschedule
    await hold('x4', 'CLINIC', 'APPOINTMENT', 7, 8, 'clinic_a'); // the old time is free again
  });

  it('[I-080] concurrent cross-clinic bookings of one slot: exactly one wins', async () => {
    const pid = await surgeonRecord();
    const cal = c.get(ProfessionalCalendarService);
    const out = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => cal.hold({ practitionerId: pid, source: 'CLINIC' as never, sourceRef: `k${i}`, category: 'APPOINTMENT' as never, orgRef: `clinic_${i % 4}`, facilityId: `clinic_${i % 4}`, startsAt: day(10), endsAt: day(11), actor: 'seed' })));
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await c.prisma.professionalCalendarEntry.count()).toBe(1);
  });

  // ───────── money ─────────
  it('[I-096][I-097][I-098][I-099][I-100][I-103][I-104] personal earnings from several sources, once each, per currency, apart from organisation views', async () => {
    const pid = await surgeonRecord();
    for (const [id, sub] of [['fac_a', 'sub_hp_a'], ['fac_b', 'sub_hp_b']] as const) {
      await c.prisma.registryFacility.create({ data: { id, market: 'EG', kind: 'HOSPITAL', nameEn: `Synthetic ${id}`, nameAr: 'مستشفى', licenceAuthority: 'SYN', licenceNumber: id, procedureCapabilities: [], status: 'VERIFIED', createdBy: 'seed' } });
      await c.prisma.surgicalActorScope.create({ data: { sub, kind: 'FACILITY', ref: id, grantedBy: 'seed' } });
    }
    const fin = c.get(ProfessionalFinanceService);
    const row = (over: Record<string, unknown>) => ({ practitionerId: pid, source: 'SURGICAL', currency: 'EGP', status: 'EXPECTED' as const, occurredAt: new Date(), kind: 'SURGEON_FEE' as never, ...over }) as never;
    await fin.recordEarning(row({ orgRef: 'fac_a', sourceRef: 'e1', amountMinor: 100 }));
    await fin.recordEarning(row({ orgRef: 'fac_a', sourceRef: 'e1', amountMinor: 100 }));
    await fin.recordEarning(row({ orgRef: 'fac_b', sourceRef: 'e2', amountMinor: 200 }));
    await fin.recordEarning(row({ orgRef: 'agency_1', source: 'MEDICAL_TRAVEL', sourceRef: 'e3', amountMinor: 50, currency: 'USD' }));
    const mine = (await get(doctor, `${PRO}/me/finance`).expect(200)).body;
    expect(mine.totals.sort((x: { currency: string }, y: { currency: string }) => x.currency.localeCompare(y.currency))).toEqual([{ currency: 'EGP', outstandingMinor: 300, settledMinor: 0 }, { currency: 'USD', outstandingMinor: 50, settledMinor: 0 }]);
    await get(hpA, `${PRO}/organizations/fac_a/finance`).expect(403);
    await get(hpA, `${PRO}/organizations/fac_b/finance`).expect(403);
  });

  // ───────── reputation and resilience ─────────
  it('[I-128] concurrent identity creation yields one record', async () => {
    const out = await Promise.all(Array.from({ length: 10 }, () => post(a, `${ID}/organizations`, org('555'))));
    expect(out.filter((r) => r.status === 201)).toHaveLength(1);
    expect(out.filter((r) => r.status === 409)).toHaveLength(9);
  });

  it('[I-129] concurrent relationship approval applies once', async () => {
    const r = (await post(await repOf('org_a'), `${ID}/relationships`, { type: 'MEMBER_OF', source: { kind: 'ACCOUNT', id: 'sub_doc' }, target: { kind: 'ORGANIZATION', id: 'org_a' }, evidenceRef: 'e' }).expect(201)).body;
    const out = await Promise.all(Array.from({ length: 8 }, () => post(doctor, `${ID}/relationships/${r.id}/decision`, { decision: 'APPROVE', version: r.version })));
    expect(out.filter((x) => x.status === 201)).toHaveLength(1);
    expect(await c.prisma.outboxEvent.count({ where: { type: 'IdentityRelationshipChanged', aggregateId: r.id } })).toBe(2);
  });

  it('[I-131][I-135] a crash in the audit write rolls the identity change back, and the retry succeeds', async () => {
    await c.prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION q_crash() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''qualification crash''; END'`);
    await c.prisma.$executeRawUnsafe(`CREATE TRIGGER q_crash_t BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION q_crash()`);
    try {
      expect((await post(a, `${ID}/organizations`, org('9'))).status).toBe(500);
    } finally { await c.prisma.$executeRawUnsafe(`DROP TRIGGER q_crash_t ON "AuditLog"`); }
    expect(await c.prisma.masterOrganization.count()).toBe(0);
    await createOrg('9');
  });

  it('[I-134] replaying an old approval after revocation grants nothing', async () => {
    const m = await relate('MEMBER_OF', 'sub_doc', 'org_a', ['SCHEDULE']);
    await post(a, `${ID}/relationships/${m.id}/status`, { status: 'REVOKED', version: m.version, reason: 'left' }).expect(201);
    expect((await post(b, `${ID}/relationships/${m.id}/decision`, { decision: 'APPROVE', version: 1 })).status).toBe(409);
    expect(await can(doctor, 'SCHEDULE', { organizationId: 'org_a' })).toBe(false);
  });

  it('[I-139] one agency’s representative cannot read another’s relationships or credentials', async () => {
    await relate('REPRESENTS', 'sub_owner_a', 'agency_a', ['VIEW_ORG', 'MANAGE_RELATIONSHIPS']);
    await relate('REPRESENTS', 'sub_owner_b', 'agency_b', ['VIEW_ORG', 'MANAGE_RELATIONSHIPS']);
    await get(ownerA, `${ID}/relationships?kind=ORGANIZATION&id=agency_b`).expect(404);
    await get(ownerA, `${ID}/credentials?kind=ORGANIZATION&id=agency_b`).expect(404);
    await get(stranger, `${ID}/relationships?kind=ORGANIZATION&id=agency_a`).expect(404);
  });
});
