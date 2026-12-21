import {
  affectedByDowntime, applyRadiologyEvent, checkDocument, checkViewerUrl, chooseFallback, clampShareHours, confirmGate, decideShareAccess, emptyReason, machineUsable, mayDecideCheck, newRadiologyState, planSlots, publicExam, reassign, requiredChecks, resolveEffectiveScope, routeChecks,
  shareTokenHash, verifyStudyMatch, RadiologySiteError, type Reservation, type RoutedCheck,
} from './radiology-site-core';
import { departmentTenant, EXAMS, independentTenant, NOW } from './radiology-site.testkit';

const T = independentTenant(); const chest = EXAMS[0]; const ct = EXAMS[1]; const mr = EXAMS[2];
const plan = (o: Partial<Parameters<typeof planSlots>[0]> = {}, exam = chest) => planSlots({ exam, branchId: 'B1', from: '2026-12-22T08:00:00Z', to: '2026-12-22T18:00:00Z', openingHours: { startHour: 8, endHour: 18 }, equipment: T.equipment, rooms: T.rooms, downtime: [], bookings: [], roster: T.roster, staffBusy: [], organizationId: 'orgIND', now: NOW, ...o });

describe('effective scope', () => {
  it('an independent centre is entirely its own', () => {
    const s = resolveEffectiveScope(T.profile);
    expect(s).toMatchObject({ mode: 'INDEPENDENT_CENTRE', branding: { source: 'OWN' }, staffPoolRef: 'pool-ind', permissionSetRef: 'perm-ind', financial: { entity: 'CENTRE', ledgerRef: 'led-ind', payeeRef: 'payee-ind' } });
  });
  it('a department without a brand shows the parent brand, keeps its own staff and permissions, and its money is the PARENT ledger under the department cost centre', () => {
    const s = resolveEffectiveScope(departmentTenant().profile);
    expect(s.branding.source).toBe('PARENT'); expect(s.branding.displayName.en).toBe('Cedar General Hospital');
    expect(s).toMatchObject({ staffPoolRef: 'pool-dept', permissionSetRef: 'perm-dept', financial: { entity: 'PARENT_FACILITY', ledgerRef: 'led-hosp', payeeRef: 'payee-hosp', costCentre: 'CC-RAD' } });
  });
  it('a department with its own brand overrides the parent; it never uses the unused own ledger', () => {
    const s = resolveEffectiveScope(departmentTenant({ ownBrand: true }).profile);
    expect(s.branding.source).toBe('DEPARTMENT_OVERRIDE'); expect(s.financial.ledgerRef).toBe('led-hosp'); expect(s.financial.payeeRef).not.toBe('payee-dept-unused');
  });
  it('refuses a department with no parent ledger or no brand at all', () => {
    expect(() => resolveEffectiveScope({ ...departmentTenant().profile, parentLedgerRef: null })).toThrow(RadiologySiteError);
    expect(() => resolveEffectiveScope({ ...departmentTenant().profile, parentBranding: null })).toThrow(/brand/);
  });
});

describe('public catalog projection', () => {
  const now = NOW;
  it('shows only centre-approved preparation text and says so when it is not approved', () => {
    expect(publicExam(chest, T.equipment, [], now)).toMatchObject({ preparationNote: 'CENTRE_APPROVED', preparation: { version: 2 } });
    const draft = publicExam(ct, T.equipment, [], now); expect(draft.preparation).toBeNull(); expect(draft.preparationNote).toBe('PROVIDED_AFTER_REVIEW'); expect(JSON.stringify(draft)).not.toContain('DRAFT');
  });
  it('price basis never invents an amount; equipment is shown by modality, never serial or room', () => {
    expect(publicExam(mr, T.equipment, [], now).price).toMatchObject({ basis: 'QUOTE_ON_REVIEW', amountMinor: null, note: 'QUOTED_AFTER_REVIEW' });
    expect(publicExam(EXAMS[3], T.equipment, [], now).price).toMatchObject({ basis: 'INSURANCE_ONLY', amountMinor: null });
    expect(publicExam(ct, T.equipment, [], now).price).toMatchObject({ amountMinor: 250000, note: 'STARTING_FROM' });
    const s = JSON.stringify(publicExam(chest, T.equipment, [], now)); expect(s).not.toContain('XR-1'); expect(s).not.toContain('R-XR');
  });
  it('equipment availability follows downtime and status', () => {
    expect(publicExam(chest, T.equipment, [{ equipmentId: 'XR-1', startsAt: '2026-12-21T00:00:00Z', endsAt: null }], now).equipment.available).toBe(false);
    expect(publicExam(chest, T.equipment.map((e) => (e.equipmentId === 'XR-1' ? { ...e, status: 'CALIBRATION_LAPSED' as const } : e)), [], now).equipment.available).toBe(false);
  });
});

describe('checks and routing', () => {
  it('derives checks on the server from exam and answers', () => {
    expect(requiredChecks(chest, { payer: 'SELF_PAY', pregnancyPossible: 'NO', implants: 'NO' })).toEqual(['REFERRAL_VERIFICATION']);
    expect(requiredChecks(chest, { payer: 'SELF_PAY', pregnancyPossible: 'UNKNOWN', implants: 'NO' })).toContain('PREGNANCY_SCREEN');
    expect(requiredChecks(ct, { payer: 'INSURANCE', pregnancyPossible: 'NO', implants: 'NO' })).toEqual(['REFERRAL_VERIFICATION', 'INSURANCE_PREAUTH', 'CONTRAST_SAFETY', 'RENAL_FUNCTION']);
    expect(requiredChecks(mr, { payer: 'SELF_PAY', pregnancyPossible: 'NO', implants: 'YES' })).toContain('IMPLANT_MR_SAFETY');
    expect(requiredChecks(mr, { payer: 'SELF_PAY', pregnancyPossible: 'NO', implants: 'NO' })).not.toContain('IMPLANT_MR_SAFETY');
  });
  it('routes each check only to qualified, active staff of that branch and tenant; nobody qualified = unroutable', () => {
    let n = 0; const r = routeChecks(['REFERRAL_VERIFICATION', 'CONTRAST_SAFETY', 'IMPLANT_MR_SAFETY'], 'B1', 'orgIND', T.roster, () => `c${++n}`);
    expect(r.checks.find((c) => c.kind === 'CONTRAST_SAFETY')?.assigneePool).toEqual(['rl1']); expect(r.unroutable).toEqual([]);
    expect(routeChecks(['CONTRAST_SAFETY'], 'B2', 'orgIND', T.roster, () => 'x').unroutable).toEqual(['CONTRAST_SAFETY']);
    expect(routeChecks(['CONTRAST_SAFETY'], 'B1', 'orgOTHER', T.roster, () => 'x').unroutable).toEqual(['CONTRAST_SAFETY']);
    expect(routeChecks(['CONTRAST_SAFETY'], 'B1', 'orgIND', T.roster.map((s) => (s.staffId === 'rl1' ? { ...s, active: false } : s)), () => 'x').unroutable).toEqual(['CONTRAST_SAFETY']);
  });
  const chk = (kind: RoutedCheck['kind']): RoutedCheck => ({ checkId: 'c', kind, status: 'PENDING', routedTo: 'RADIOLOGIST', assigneePool: [], decidedBy: null, decidedAt: null, note: null });
  it('only a qualified role of the right organisation and branch may decide', () => {
    const rg = T.roster.find((s) => s.staffId === 'rg1')!; const rl = T.roster.find((s) => s.staffId === 'rl1')!; const rq = { organizationId: 'orgIND', branchId: 'B1' }; const none = new Set<never>();
    expect(mayDecideCheck(chk('CONTRAST_SAFETY'), rg, rq, none, 'PASSED')).toEqual({ ok: false, code: 'NOT_QUALIFIED' });
    expect(mayDecideCheck(chk('CONTRAST_SAFETY'), rl, rq, none, 'PASSED')).toEqual({ ok: true });
    expect(mayDecideCheck(chk('CONTRAST_SAFETY'), rl, { ...rq, branchId: 'B2' }, none, 'PASSED')).toEqual({ ok: false, code: 'WRONG_BRANCH' });
    expect(mayDecideCheck(chk('CONTRAST_SAFETY'), rl, { ...rq, organizationId: 'x' }, none, 'PASSED')).toEqual({ ok: false, code: 'WRONG_ORGANIZATION' });
    expect(mayDecideCheck(chk('REFERRAL_VERIFICATION'), T.roster.find((s) => s.staffId === 'i1'), rq, none, 'PASSED')).toEqual({ ok: false, code: 'DOCUMENT_MISSING' });
    expect(mayDecideCheck({ ...chk('CONTRAST_SAFETY'), status: 'PASSED' }, rl, rq, none, 'PASSED')).toEqual({ ok: false, code: 'CHECK_ALREADY_DECIDED' });
  });
  it('the confirm gate needs every check, an approved review, a settled insurance state and a live reservation', () => {
    const ok = { checks: [{ ...chk('REFERRAL_VERIFICATION'), status: 'PASSED' as const }], unroutable: [], review: 'APPROVED' as const, insurance: 'NOT_APPLICABLE' as const, reservationLive: true };
    expect(confirmGate(ok)).toEqual({ ok: true });
    expect(confirmGate({ ...ok, insurance: 'PENDING' })).toMatchObject({ code: 'INSURANCE_PENDING' });
    expect(confirmGate({ ...ok, insurance: 'DENIED' })).toMatchObject({ code: 'INSURANCE_DENIED' });
    expect(confirmGate({ ...ok, checks: [chk('CONTRAST_SAFETY')] })).toMatchObject({ code: 'CHECKS_PENDING' });
    expect(confirmGate({ ...ok, unroutable: ['CONTRAST_SAFETY'] })).toMatchObject({ code: 'NO_QUALIFIED_STAFF' });
    expect(confirmGate({ ...ok, review: 'IN_REVIEW' })).toMatchObject({ code: 'REVIEW_NOT_APPROVED' });
    expect(confirmGate({ ...ok, reservationLive: false })).toMatchObject({ code: 'RESERVATION_LOST' });
  });
});

describe('reservation planning', () => {
  it('needs modality, machine, room, personnel and duration together, inside opening hours', () => {
    const o = plan(); expect(o[0]).toMatchObject({ startsAt: '2026-12-22T08:00:00.000Z', equipmentId: 'XR-1', roomId: 'R-XR' }); expect(o[0].staff).toEqual([{ role: 'RADIOGRAPHER', staffId: 'rg1' }]);
    expect(plan({ from: '2026-12-22T06:00:00Z', to: '2026-12-22T08:00:00Z' })).toEqual([]);
    expect(plan({ roster: T.roster.filter((s) => !s.roles.includes('RADIOGRAPHER')) })).toEqual([]);
  });
  it('contrast CT needs a radiographer AND a radiologist; MR a radiographer and an MR safety officer', () => {
    expect(plan({}, ct)[0].staff.map((s) => s.role)).toEqual(['RADIOGRAPHER', 'RADIOLOGIST']);
    expect(plan({}, mr)[0].staff.map((s) => s.role)).toEqual(['RADIOGRAPHER', 'MR_SAFETY_OFFICER']);
    expect(plan({ roster: T.roster.filter((s) => s.staffId !== 'ms1') }, mr)).toEqual([]);
  });
  it('machine downtime removes the machine for the whole window only', () => {
    const d = [{ equipmentId: 'XR-1', startsAt: '2026-12-22T08:00:00Z', endsAt: '2026-12-22T09:00:00Z' }];
    expect(plan({ downtime: d })[0].startsAt).toBe('2026-12-22T09:00:00.000Z');
    expect(machineUsable(T.equipment[0], d, new Date('2026-12-22T08:30:00Z'))).toBe(false); expect(machineUsable(T.equipment[0], d, new Date('2026-12-22T10:00:00Z'))).toBe(true);
    const e = { exam: chest, branchId: 'B1', equipment: T.equipment, downtime: [], now: NOW, openingHours: { startHour: 8, endHour: 18 } };
    expect(emptyReason({ ...e, downtime: [{ equipmentId: 'XR-1', startsAt: '2026-12-21T00:00:00Z', endsAt: null }] }, [])).toBe('SERVICE_PAUSED');
    expect(emptyReason({ ...e, openingHours: { startHour: 8, endHour: 8 } }, [])).toBe('BRANCH_CLOSED');
    expect(emptyReason(e, [])).toBe('NO_AVAILABILITY');
  });
  it('the turnover gap blocks an overlapping start', () => {
    const b = [{ bookingId: 'b', equipmentId: 'XR-1', roomId: 'R-XR', staffIds: ['rg1'], startsAt: '2026-12-22T08:00:00.000Z', endsAt: '2026-12-22T08:15:00.000Z' }];
    expect(plan({ bookings: b })[0].startsAt).toBe('2026-12-22T08:30:00.000Z'); // 15 min exam + 10 min turnover, on the next 15 min step
  });
  const res: Reservation = { reservationId: 'r1', examRef: ct.examRef, branchId: 'B1', modality: 'CT', equipmentId: 'CT-1', roomId: 'R-CT1', staff: [{ role: 'RADIOGRAPHER', staffId: 'rg1' }, { role: 'RADIOLOGIST', staffId: 'rl1' }], startsAt: '2026-12-22T09:00:00.000Z', endsAt: '2026-12-22T09:30:00.000Z', durationMinutes: 30 };
  const base = { exam: ct, branchId: 'B1', equipment: T.equipment, rooms: T.rooms, downtime: [], bookings: [{ bookingId: 'r1', equipmentId: 'CT-1', roomId: 'R-CT1', staffIds: ['rg1', 'rl1'], startsAt: res.startsAt, endsAt: res.endsAt }], roster: T.roster, staffBusy: [], organizationId: 'orgIND', now: NOW, openingHours: { startHour: 8, endHour: 18 } };
  it('reassignment moves to another machine and never to the failed one; none available is reported, not hidden', () => {
    expect(reassign(res, 'MACHINE_DOWNTIME', base, { equipmentId: 'CT-1' })).toMatchObject({ result: 'REASSIGNED', to: { equipmentId: 'CT-2', startsAt: res.startsAt } });
    expect(reassign(res, 'MACHINE_DOWNTIME', { ...base, equipment: T.equipment.filter((e) => e.equipmentId !== 'CT-2'), horizonDays: 1 }, { equipmentId: 'CT-1' }).result).toBe('NONE_AVAILABLE');
    const staff = reassign(res, 'STAFF_UNAVAILABLE', { ...base, roster: T.roster.concat([{ staffId: 'rg3', branchIds: ['B1'], roles: ['RADIOGRAPHER'], active: true, organizationId: 'orgIND' }]) }, { staffId: 'rg1' });
    expect(staff.to?.staff.find((s) => s.role === 'RADIOGRAPHER')?.staffId).not.toBe('rg1');
  });
  it('lists the reservations a downtime window affects', () => {
    expect(affectedByDowntime([res], { equipmentId: 'CT-1', startsAt: '2026-12-22T09:15:00Z', endsAt: null })).toHaveLength(1);
    expect(affectedByDowntime([res], { equipmentId: 'CT-1', startsAt: '2026-12-22T10:00:00Z', endsAt: null })).toHaveLength(0);
    expect(affectedByDowntime([res], { equipmentId: 'CT-2', startsAt: '2026-12-22T09:15:00Z', endsAt: null })).toHaveLength(0);
  });
});

describe('separate radiology statuses', () => {
  it('each axis moves forward only; replay, stale and illegal jumps never regress', () => {
    let s = newRadiologyState('NOT_APPLICABLE');
    const ap = (axis: 'review' | 'appointment' | 'examination' | 'interpretation', to: string, seq: number, id: string) => { const r = applyRadiologyEvent(s, { eventId: id, axis, to, seq }); s = r.state; return r.outcome; };
    expect(ap('review', 'IN_REVIEW', 1, 'e1')).toBe('APPLIED'); expect(ap('review', 'IN_REVIEW', 1, 'e1')).toBe('DUPLICATE'); expect(ap('review', 'APPROVED', 1, 'e2')).toBe('STALE');
    expect(ap('examination', 'ACQUIRED', 1, 'e3')).toBe('ILLEGAL'); expect(s.examination).toBe('NOT_STARTED');
    expect(ap('interpretation', 'FINAL', 1, 'e4')).toBe('ILLEGAL');
    ap('interpretation', 'PENDING_INTERPRETATION', 2, 'e5'); ap('interpretation', 'IN_INTERPRETATION', 3, 'e6'); ap('interpretation', 'FINAL', 4, 'e7'); expect(s.reportVersion).toBe(1);
    ap('interpretation', 'REVISED', 5, 'e8'); ap('interpretation', 'FINAL', 6, 'e9'); expect(s.reportVersion).toBe(2);
  });
});

describe('study match and viewer', () => {
  const req = { accession: 'ACC1', subjectKey: 'sub:p1', organizationId: 'orgIND', modality: 'XR' as const, appointmentStartsAt: '2026-12-22T08:00:00Z' };
  const study = { studyRef: 's', accession: 'ACC1', subjectKey: 'sub:p1', organizationId: 'orgIND', modality: 'XR', performedAt: '2026-12-22T08:10:00Z', present: true };
  it('opens only when patient, accession, tenant, modality and date agree', () => {
    expect(verifyStudyMatch(req, study)).toEqual({ ok: true });
    expect(verifyStudyMatch(req, null)).toEqual({ ok: false, code: 'STUDY_MISSING' });
    expect(verifyStudyMatch(req, { ...study, present: false })).toEqual({ ok: false, code: 'STUDY_MISSING' });
    expect(verifyStudyMatch(req, { ...study, subjectKey: 'sub:p2' })).toEqual({ ok: false, code: 'STUDY_PATIENT_MISMATCH' });
    expect(verifyStudyMatch(req, { ...study, organizationId: 'orgX' })).toEqual({ ok: false, code: 'STUDY_TENANT_MISMATCH' });
    expect(verifyStudyMatch(req, { ...study, accession: 'ACC2' })).toEqual({ ok: false, code: 'STUDY_ACCESSION_MISMATCH' });
    expect(verifyStudyMatch(req, { ...study, modality: 'CT' })).toEqual({ ok: false, code: 'STUDY_MODALITY_MISMATCH' });
    expect(verifyStudyMatch(req, { ...study, performedAt: '2026-11-01T00:00:00Z' })).toEqual({ ok: false, code: 'STUDY_DATE_MISMATCH' });
    expect(verifyStudyMatch({ ...req, accession: null }, study)).toEqual({ ok: false, code: 'STUDY_ACCESSION_MISMATCH' });
  });
  const origins = ['https://viewer.test.kiorly.example']; const exp = new Date(NOW.getTime() + 600_000).toISOString();
  it('a viewer URL must be https, on an approved origin, short-lived and free of identity: no public image URL', () => {
    expect(checkViewerUrl('https://viewer.test.kiorly.example/o/opaque', origins, exp, NOW)).toEqual({ ok: true });
    expect(checkViewerUrl('http://viewer.test.kiorly.example/o/x', origins, exp, NOW)).toMatchObject({ code: 'VIEWER_URL_NOT_HTTPS' });
    expect(checkViewerUrl('https://evil.example/o/x', origins, exp, NOW)).toMatchObject({ code: 'VIEWER_ORIGIN_NOT_APPROVED' });
    expect(checkViewerUrl('https://viewer.test.kiorly.example/o/x?studyUID=1', origins, exp, NOW)).toMatchObject({ code: 'VIEWER_URL_LEAKS_IDENTITY' });
    expect(checkViewerUrl('https://viewer.test.kiorly.example/o/x?patientId=1', origins, exp, NOW)).toMatchObject({ code: 'VIEWER_URL_LEAKS_IDENTITY' });
    expect(checkViewerUrl('https://viewer.test.kiorly.example/studies/1.2.840.113619.2.55.3', origins, exp, NOW)).toMatchObject({ code: 'VIEWER_URL_LEAKS_IDENTITY' });
    expect(checkViewerUrl('https://viewer.test.kiorly.example/o/x', origins, new Date(NOW.getTime() + 3_600_000).toISOString(), NOW)).toMatchObject({ code: 'VIEWER_EXPIRY_INVALID' });
    expect(checkViewerUrl('https://viewer.test.kiorly.example/o/x', [], exp, NOW)).toMatchObject({ code: 'VIEWER_ORIGIN_NOT_APPROVED' });
  });
  it('images are never the only way: unsupported devices, screen readers, missing study and no-image centres get the report page', () => {
    expect(chooseFallback('VIEWER_CAPABLE', true, true)).toEqual({ kind: 'NONE' });
    expect(chooseFallback('UNSUPPORTED', true, true)).toMatchObject({ kind: 'REPORT_PAGE', reason: 'DEVICE_UNSUPPORTED' });
    expect(chooseFallback('SCREEN_READER', true, true)).toMatchObject({ reason: 'SCREEN_READER' });
    expect(chooseFallback('LOW_BANDWIDTH', true, true)).toMatchObject({ reason: 'LOW_BANDWIDTH' });
    expect(chooseFallback('VIEWER_CAPABLE', true, false)).toMatchObject({ reason: 'STUDY_UNAVAILABLE', next: 'REQUEST_IMAGE_COPY_AT_CENTRE' });
    expect(chooseFallback('VIEWER_CAPABLE', false, true)).toMatchObject({ reason: 'VIEWER_NOT_OFFERED' });
  });
});

describe('authorised sharing', () => {
  const grant = (o = {}) => ({ shareId: 's', requestId: 'r', siteId: 'siteIND', organizationId: 'orgIND', audience: 'REFERRER' as const, createdBySubject: 'sub:p1', tokenHash: shareTokenHash('tok'), expiresAt: '2026-12-21T09:00:00Z', revokedAt: null, uses: 0, createdAt: NOW.toISOString(), ...o });
  const c = (o = {}) => ({ siteId: 'siteIND', organizationId: 'orgIND', now: NOW, release: 'RELEASED' as const, reportVersion: 1, versionAtShare: 1, ...o });
  it('serves the latest released report while valid; every miss looks the same', () => {
    expect(decideShareAccess(grant(), 'tok', c())).toEqual({ ok: true, serve: 'LATEST_RELEASED_REPORT', revisedSinceShared: false });
    expect(decideShareAccess(grant(), 'tok', c({ reportVersion: 2 }))).toMatchObject({ ok: true, revisedSinceShared: true });
    for (const bad of [decideShareAccess(null, 'tok', c()), decideShareAccess(grant(), 'wrong', c()), decideShareAccess(grant(), 'tok', c({ siteId: 'other' })), decideShareAccess(grant(), 'tok', c({ organizationId: 'other' }))]) expect(bad).toEqual({ ok: false, code: 'SHARE_NOT_FOUND' });
  });
  it('expired, revoked, withdrawn and not-yet-released report refuse', () => {
    expect(decideShareAccess(grant(), 'tok', c({ now: new Date('2026-12-21T09:00:01Z') }))).toEqual({ ok: false, code: 'SHARE_EXPIRED' });
    expect(decideShareAccess(grant({ revokedAt: NOW.toISOString() }), 'tok', c())).toEqual({ ok: false, code: 'SHARE_REVOKED' });
    expect(decideShareAccess(grant(), 'tok', c({ release: 'WITHDRAWN' }))).toEqual({ ok: false, code: 'REPORT_WITHDRAWN' });
    expect(decideShareAccess(grant(), 'tok', c({ release: 'NOT_RELEASED' }))).toEqual({ ok: false, code: 'REPORT_NOT_RELEASED' });
  });
  it('sharing lasts 1 to 168 hours', () => { expect([clampShareHours(0), clampShareHours(1), clampShareHours(168), clampShareHours(169), clampShareHours(1.5), clampShareHours('5')]).toEqual([null, 1, 168, null, null, null]); });
});

describe('documents', () => {
  const pdf = Buffer.from('%PDF-1.4 x'); const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')]);
  it('proves the type from the bytes, limits size and kinds', () => {
    expect(checkDocument('REFERRAL', 'application/pdf', pdf)).toMatchObject({ ok: true, sizeBytes: 10 });
    expect(checkDocument('REFERRAL', 'image/png', png)).toMatchObject({ ok: true });
    expect(checkDocument('REFERRAL', 'application/pdf', png)).toEqual({ ok: false, code: 'DOCUMENT_CONTENT_MISMATCH' });
    expect(checkDocument('REFERRAL', 'text/html', Buffer.from('<script>'))).toEqual({ ok: false, code: 'DOCUMENT_MIME_NOT_ALLOWED' });
    expect(checkDocument('SELFIE', 'application/pdf', pdf)).toEqual({ ok: false, code: 'DOCUMENT_KIND_INVALID' });
    expect(checkDocument('REFERRAL', 'application/pdf', Buffer.alloc(0))).toEqual({ ok: false, code: 'DOCUMENT_EMPTY' });
    expect(checkDocument('REFERRAL', 'application/pdf', Buffer.alloc(5 * 1024 * 1024 + 1))).toEqual({ ok: false, code: 'DOCUMENT_TOO_LARGE' });
  });
});
