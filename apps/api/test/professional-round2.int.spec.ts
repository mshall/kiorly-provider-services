import 'reflect-metadata';
import { createCtx, productHeaders, TestCtx } from './harness';
import { ProfessionalCalendarService } from '../src/professional/professional-public';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';

/** Round 2: facility limits, external calendar (mock), organisation home, roles and notifications, product notices and earnings, self-review. Synthetic data only. */
/** Provider half of professional-round2. Three review cases (self-review guard, surgery review, hospital reply) use the marketplace feedback service and routes and live in the two-service project. */
describe('professional operating system, round 2', () => {
  let c: TestCtx;
  let calendar: ProfessionalCalendarService;
  type H = { Authorization: string };
  let ops: H, doctor: H, manager: H, member: H, patient: H;
  let pid: string;
  const BASE = '/api/v1/professional';
  const day = (d: number, h: number) => new Date(Date.UTC(2027, 5, d, h)).toISOString();
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const flag = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const hold = (reference: string, from: string, to: string, extra: object = {}) => c.http().post(`${BASE}/organizations/fac_a/holds`).set(manager).send({ practitionerId: pid, reference, category: 'APPOINTMENT', startsAt: from, endsAt: to, ...extra });
  const product = (path: string, body: object, key = 'kiorly-clinic') => {
    const raw = JSON.stringify(body);
    return c.http().post(`${BASE}/product/${path}`).set(productHeaders(key, `${BASE}/product/${path}`, undefined, 'POST', raw)).set('content-type', 'application/json').send(raw);
  };
  const relate = (type: string, sourceKind: string, sourceId: string, targetKind: string, targetId: string, permissions: string[] = [], extra: object = {}) =>
    c.prisma.identityRelationship.create({ data: { type, sourceKind, sourceId, targetKind, targetId, permissions, status: 'ACTIVE', requestedBy: 'seed', requestedSide: 'SOURCE', ...extra } });

  beforeAll(async () => { c = await createCtx(); calendar = c.get(ProfessionalCalendarService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = await mfa('adm1', ['super_admin', 'ops_admin']);
    doctor = await c.as('sub_doc', { roles: ['clinician'] });
    manager = await c.as('sub_mgr', { roles: ['hospital_partner'] });
    member = await c.as('sub_member');
    patient = await c.as('sub_pat');
    await flag('kiorly.professional_workspace');
    pid = (await c.prisma.registryPractitioner.create({ data: { accountSub: 'sub_doc', market: 'EG', nameEn: 'Synthetic Surgeon', nameAr: 'جراح تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'L1', status: 'VERIFIED', createdBy: 'seed', verifiedBy: 'seed2' } })).id;
    await c.prisma.registryFacility.create({ data: { id: 'fac_a', market: 'EG', kind: 'HOSPITAL', nameEn: 'Synthetic Hospital', nameAr: 'مستشفى تجريبي', licenceAuthority: 'SYN', licenceNumber: 'fa', procedureCapabilities: [], status: 'VERIFIED', createdBy: 'seed' } });
    await c.prisma.registryAffiliation.create({ data: { practitionerId: pid, facilityId: 'fac_a', status: 'ACTIVE', requestedBy: 'seed', decidedBy: 'seed2' } });
    await c.prisma.surgicalActorScope.create({ data: { sub: 'sub_mgr', kind: 'FACILITY', ref: 'fac_a', grantedBy: 'seed' } });
    await c.prisma.masterOrganization.create({ data: { id: 'uo_1', legalName: 'Synthetic Group', legalNameAr: 'مجموعة تجريبية', registrationAuthority: 'SYN', registrationNumber: 'R1', status: 'VERIFIED', createdBy: 'seed' } });
    await relate('OPERATES', 'ORGANIZATION', 'uo_1', 'FACILITY', 'fac_a');
  });

  it('facility opening hours and resource capacity hold across practitioners and concurrent requests', async () => {
    await c.http().put(`${BASE}/organizations/fac_a/scheduling`).set(manager).send({ hours: [{ weekday: 1, startMinute: 360, endMinute: 1200, timezone: 'UTC' }], resources: [{ resourceKey: 'mri', capacity: 2 }] }).expect(200);
    await c.http().put(`${BASE}/organizations/fac_a/scheduling`).set(member).send({ resources: [] }).expect(403);
    expect((await hold('h0', day(7, 4), day(7, 5))).body.code).toBe('OUTSIDE_FACILITY_HOURS');
    const others = await Promise.all(Array.from({ length: 6 }, (_, i) => c.prisma.registryPractitioner.create({ data: { market: 'EG', nameEn: `P${i}`, nameAr: 'طبيب', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: `X${i}`, status: 'VERIFIED', createdBy: 'seed' } })));
    const results = await Promise.allSettled(others.map((p, i) => calendar.hold({ practitionerId: p.id, source: 'HOSPITAL', sourceRef: `r${i}`, category: 'APPOINTMENT', facilityId: 'fac_a', resourceKey: 'mri', startsAt: new Date(day(7, 10)), endsAt: new Date(day(7, 11)), actor: 'seed' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(Array(4).fill('RESOURCE_NOT_AVAILABLE'));
  });

  it('on-call hours are limited per seven days and followed by blocked rest', async () => {
    await c.http().put(`${BASE}/organizations/fac_a/scheduling`).set(manager).send({ onCall: { maxMinutesPer7d: 24 * 60, restAfterMinutes: 600 } }).expect(200);
    await hold('oc1', day(7, 8), day(7, 20), { category: 'ON_CALL' }).expect(201);
    await hold('oc2', day(9, 8), day(9, 20), { category: 'ON_CALL' }).expect(201);
    expect((await hold('oc3', day(11, 8), day(11, 20), { category: 'ON_CALL' })).body.code).toBe('ON_CALL_LIMIT');
    expect((await hold('rest', day(7, 21), day(7, 22))).body.code).toBe('PRACTITIONER_NOT_AVAILABLE');
    await hold('oc4', day(17, 8), day(17, 20), { category: 'ON_CALL' }).expect(201);
  });

  it('a mock external calendar imports busy time, drops what was removed, and a failing one makes surgery fail closed', async () => {
    const created = (await c.http().post(`${BASE}/me/external-calendars`).set(doctor).send({ label: 'Mock', busy: [{ id: 'e1', startsAt: day(8, 9), endsAt: day(8, 10) }] }).expect(201)).body;
    expect(created.status).toBe('CONNECTED');
    expect(created.fixture).toBeUndefined();
    expect((await hold('x', day(8, 9), day(8, 10))).body.code).toBe('PRACTITIONER_NOT_AVAILABLE');
    await c.prisma.professionalExternalCalendar.update({ where: { id: created.id }, data: { fixture: { busy: [] } } });
    await c.http().post(`${BASE}/me/external-calendars/${created.id}/sync`).set(doctor).expect(201);
    await hold('x', day(8, 9), day(8, 10)).expect(201);
    await c.prisma.professionalExternalCalendar.update({ where: { id: created.id }, data: { fixture: { fail: true } } });
    await c.prisma.professionalLink.updateMany({ where: { product: 'EXTERNAL_CALENDAR' }, data: { lastSyncAt: new Date(Date.now() - 3_600_000) } });
    expect((await c.http().post(`${BASE}/me/external-calendars/${created.id}/sync`).set(doctor).expect(201)).body.status).toBe('ERROR');
    await expect(calendar.hold({ practitionerId: pid, source: 'SURGICAL', sourceRef: 's', category: 'SURGERY', startsAt: new Date(day(9, 9)), endsAt: new Date(day(9, 10)), actor: 'seed' })).rejects.toMatchObject({ code: 'AVAILABILITY_UNKNOWN' });
    await c.http().delete(`${BASE}/me/external-calendars/${created.id}`).set(doctor).expect(200);
    expect(await c.prisma.professionalLink.count()).toBe(0);
  });

  it('organisation home: each section is gated by what the relationship allows, and another organisation sees nothing', async () => {
    await relate('OWNS', 'ACCOUNT', 'sub_mgr', 'ORGANIZATION', 'uo_1', ['VIEW_ORG', 'MANAGE_STAFF', 'VIEW_FINANCE', 'SCHEDULE'], { allBranches: true });
    await relate('MEMBER_OF', 'ACCOUNT', 'sub_member', 'ORGANIZATION', 'uo_1', ['VIEW_ORG']);
    await relate('SUBSCRIBES_TO', 'ORGANIZATION', 'uo_1', 'PRODUCT', 'KIORLY_CLINIC');
    await relate('CONTRACTS_WITH', 'PRACTITIONER', pid, 'ORGANIZATION', 'uo_1', ['PRACTISE'], { agreementRef: 'AGR-1', validTo: new Date(Date.now() + 5 * 86_400_000) });
    const home = (await c.http().get(`${BASE}/organizations/legal/uo_1`).set(manager).expect(200)).body;
    expect(home.facilities.map((f: { id: string }) => f.id)).toEqual(['fac_a']);
    expect(home.subscriptions).toMatchObject([{ product: 'KIORLY_CLINIC', status: 'ACTIVE' }]);
    expect(home.contracts).toMatchObject([{ reference: 'AGR-1' }]);
    expect(home.partners).toMatchObject([{ type: 'CONTRACTS_WITH', nameEn: 'Synthetic Surgeon' }]);
    expect(home.finance).toHaveLength(1);
    expect(home.consolidated).toEqual([]);
    expect(home.exceptions.map((e: { kind: string }) => e.kind)).toContain('RELATIONSHIP');
    const basic = (await c.http().get(`${BASE}/organizations/legal/uo_1`).set(member).expect(200)).body;
    expect([basic.members, basic.contracts, basic.finance]).toEqual([null, null, null]);
    await c.http().get(`${BASE}/organizations/legal/uo_1`).set(patient).expect(403);
    expect((await c.http().get(`${BASE}/organizations`).set(manager).expect(200)).body.organizations).toMatchObject([{ id: 'uo_1', roles: ['OWNS'] }]);
    // the practitioner's side: contracts, roles, renewal reminder, notifications with read state
    expect((await c.http().get(`${BASE}/me/memberships`).set(doctor).expect(200)).body.memberships).toMatchObject([{ type: 'CONTRACTS_WITH', agreementRef: 'AGR-1', nameEn: 'Synthetic Group' }]);
    expect((await c.http().get(`${BASE}/me/roles`).set(doctor).expect(200)).body.roles.map((r: { mode: string }) => r.mode)).toEqual(['PATIENT', 'PRACTITIONER']);
    expect((await c.http().get(`${BASE}/me/roles`).set(manager).expect(200)).body.roles.map((r: { mode: string }) => r.mode)).toEqual(['PATIENT', 'OWNER', 'FACILITY']);
    const n = (await c.http().get(`${BASE}/me/notifications`).set(doctor).expect(200)).body;
    const renewal = n.items.find((i: { kind: string }) => i.kind === 'CONTRACT_RENEWAL');
    expect(renewal).toBeTruthy();
    await c.http().post(`${BASE}/me/notifications/read`).set(doctor).send({ ids: [renewal.id] }).expect(201);
    expect((await c.http().get(`${BASE}/me/notifications`).set(doctor).expect(200)).body.unread).toBe(n.unread - 1);
  });

  it('a product pushes a notification and reports earnings only for its linked practitioner', async () => {
    const notice = { orgRef: 'org_c', practitionerRef: 'clin_1', reference: 'n1', source: 'CLINIC', kind: 'LAB_RESULT', titleEn: 'A result needs review', titleAr: 'نتيجة تحتاج مراجعة' };
    const earning = { orgRef: 'org_c', practitionerRef: 'clin_1', reference: 'v1', source: 'CLINIC', kind: 'CONSULTATION', amountMinor: 20_000, currency: 'EGP', status: 'EXPECTED', occurredAt: day(7, 9) };
    await product('notices', notice).expect(404);
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'CLINIC', orgRef: 'org_c', externalRef: 'clin_1', createdBy: 'seed' } });
    await product('notices', notice).expect(201);
    await product('notices', notice).expect(201);
    await product('earnings', earning).expect(201);
    await product('earnings', earning).expect(201);
    await product('earnings', { ...earning, amountMinor: 1 }).expect(409);
    await product('earnings', earning, 'kiorly-dental').expect(403);
    let home = (await c.http().get(`${BASE}/me/home`).set(doctor).expect(200)).body;
    expect(home.tasks.filter((t: { kind: string }) => t.kind === 'NOTICE')).toMatchObject([{ titleEn: 'A result needs review' }]);
    expect(home.finance.totals).toEqual([{ currency: 'EGP', outstandingMinor: 20_000, settledMinor: 0 }]);
    await product('notices', { ...notice, resolved: true }).expect(201);
    home = (await c.http().get(`${BASE}/me/home`).set(doctor).expect(200)).body;
    expect(home.tasks.filter((t: { kind: string }) => t.kind === 'NOTICE')).toEqual([]);
  });

  it('reviewGuard handle (served for the marketplace feedback service): a surgeon affiliated with the facility cannot review it (403 SELF_REVIEW), an unrelated account can, and an own practitioner link blocks a practitioner review', async () => {
    const guard = c.get<ServiceHandles['reviewGuard']>(SVC.reviewGuard as never);
    await expect(guard.check({ sub: 'sub_doc', providerType: 'HOSPITAL', providerRef: 'fac_a' })).rejects.toMatchObject({ status: 403, code: 'SELF_REVIEW' });
    await expect(guard.check({ sub: 'sub_unrelated', providerType: 'HOSPITAL', providerRef: 'fac_a' })).resolves.toBeUndefined();
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'KIORLY_PROVIDER', orgRef: 'org_c', externalRef: 'prov_self', createdBy: 'seed' } });
    await expect(guard.check({ sub: 'sub_doc', providerType: 'CLINIC_DOCTOR', providerRef: 'prov_self' })).rejects.toMatchObject({ status: 403, code: 'SELF_REVIEW' });
    await expect(guard.check({ sub: 'sub_unrelated', providerType: 'CLINIC_DOCTOR', providerRef: 'prov_self' })).resolves.toBeUndefined();
  });
  it('surgicalSchedule handle (marketplace facility hold): reserve takes the surgeon time, replay converges, a clash is refused, release frees it, release of an unknown hold is a no-op', async () => {
    await flag('kiorly.professional_calendar');
    const sched = c.get<ServiceHandles['surgicalSchedule']>(SVC.surgicalSchedule as never);
    const h = (holdId: string, a: number, b: number, extra: object = {}) => ({ caseId: 'case1', holdId, market: 'EG', clinicianRef: 'sub_doc', facilityRef: 'fac_a', resourceKey: 'or1', startsAt: new Date(day(10, a)), endsAt: new Date(day(10, b)), expiresAt: new Date(Date.now() + 3_600_000), confirmed: false, ...extra });
    const active = () => c.prisma.professionalCalendarEntry.count({ where: { source: 'SURGICAL', state: { in: ['HELD', 'CONFIRMED'] } } });
    await sched.reserve(h('h1', 9, 11)); await sched.reserve(h('h1', 9, 11));
    expect(await active()).toBe(1);
    await sched.reserve(h('h1', 9, 11, { confirmed: true }));
    expect(await c.prisma.professionalCalendarEntry.count({ where: { source: 'SURGICAL', state: 'CONFIRMED' } })).toBe(1);
    await expect(calendar.hold({ practitionerId: pid, source: 'HOSPITAL', sourceRef: 'clash', category: 'APPOINTMENT', startsAt: new Date(day(10, 10)), endsAt: new Date(day(10, 12)), actor: 'seed' })).rejects.toMatchObject({ code: 'PRACTITIONER_NOT_AVAILABLE' });
    await expect(sched.reserve({ ...h('h2', 10, 12, { resourceKey: 'or2' }), caseId: 'case2' })).rejects.toMatchObject({ code: 'PRACTITIONER_NOT_AVAILABLE' });
    expect(await active()).toBe(1);
    await sched.release('unknown-case'); expect(await active()).toBe(1);
    await sched.release('case1'); await sched.release('case1');
    expect(await active()).toBe(0);
    await sched.reserve({ ...h('h3', 10, 12), caseId: 'case2' }); expect(await active()).toBe(1);
  });
});
