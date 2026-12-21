import { createServer, Server } from 'node:http';
import { createCtx, TestCtx } from './harness';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { ImagingService } from '../src/imaging/imaging.service';
import { PassportServiceTokens } from '@kiorly/platform/passport/passport-public';
import { signKiorlyRequest } from '@kiorly/contracts';
import { kiorlyPatientRef } from '@kiorly/platform/passport/passport-public';
import { HttpImagingAdapter } from '../src/imaging/imaging-http.adapter';
import { cfg } from '@kiorly/platform/common/config';

/**
 * G-XP-01 (founder decision 3 Dec 2026): Kiorly talks to a real Kiorly Radiology API behind KX_IMAGING_HTTP_ENABLED. Here the Radiology API is a
 * contract-shaped HTTP server (kiorly-radiology-marketplace.v1) that refuses a token without the operation's scope and sees patients only as the
 * per-centre pseudonym; Passport is a token endpoint that checks the client credentials. The rest is the real Kiorly API and database.
 */
const SECRET = 'svc-test-secret-not-real-0123456789';
const ORG = 'rad_org_nile';
const EVIDENCE = { licenceNo: 'SYN-FAC-1', issuer: 'Synthetic Licensing Authority', licenceValidUntil: '2030-01-01', radiationLicenceNo: 'SYN-RAD-1', radiationLicenceValidUntil: '2030-01-01', documentRef: 'ops-drive://licences/rad-nile-1.pdf', note: 'checked against the original' };
class FakePassport {
  server!: Server; port = 0; tokenCalls = 0; refuse = false;
  async start() {
    this.server = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/.well-known/openid-configuration') return void res.end(JSON.stringify({ issuer: this.url, token_endpoint: `${this.url}/token` }));
      if (req.url === '/token' && req.method === 'POST') {
        this.tokenCalls++;
        const auth = Buffer.from(String(req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
        const f = new URLSearchParams(raw);
        if (this.refuse || auth !== `${cfg().passportServiceClientId}:${SECRET}` || f.get('grant_type') !== 'client_credentials' || f.get('resource') !== 'urn:kiorly:radiology') { res.statusCode = 401; return void res.end('{"error":"invalid_client"}'); }
        return void res.end(JSON.stringify({ access_token: `tok:${f.get('scope')}`, token_type: 'Bearer', expires_in: 900 }));
      }
      res.statusCode = 404; res.end('{}');
    }); });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.port = (this.server.address() as any).port; return this;
  }
  get url() { return `http://127.0.0.1:${this.port}`; }
  stop() { return new Promise((r) => this.server.close(r)); }
}
/** Contract-shaped centre: contracts 1.36.0 openapi/kiorly-radiology-partner.v1 (facilities, services, slots, book, status, cancel, inbox, reports). */
class FakeRadiology {
  server!: Server; port = 0; calls: Array<{ method: string; path: string; body: any; scope: string }> = []; bookings = new Map<string, any>(); inbound: any[] = []; reports: Array<{ patientRef: string; reportId: string }> = []; linked = new Set<string>(); down = false; licence: Record<string, string> | null = null;
  async start() {
    const need: Array<[RegExp, string, string]> = [[/^\/partner\/v1\/facilities(\/[^/]+\/(services|slots))?$/, 'GET', 'radiology.partner.read'], [/^\/partner\/v1\/bookings\/[^/]+$/, 'GET', 'radiology.partner.read'], [/^\/partner\/v1\/bookings(\/[^/]+\/cancel)?$/, 'POST', 'radiology.partner.book'], [/^\/partner\/v1\/inbound\/events$/, 'POST', 'radiology.partner.inbox'], [/^\/partner\/v1\/patients\//, 'GET', 'radiology.partner.reports']];
    this.server = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      const u = new URL(req.url!, 'http://x'); const p = u.pathname; const body = raw ? JSON.parse(raw) : undefined;
      const scope = String(req.headers.authorization ?? '').replace(/^Bearer tok:/, '');
      this.calls.push({ method: req.method!, path: p, body, scope });
      const send = (s: number, b: unknown) => { res.statusCode = s; res.end(JSON.stringify(b)); };
      if (this.down) return send(503, { code: 'PARTNER_API_NOT_CONFIGURED', message: 'x' });
      const rule = need.find(([re, m]) => re.test(p) && m === req.method);
      if (!rule) return send(404, { code: 'NOT_FOUND', message: 'route' });
      if (!scope.split(' ').includes(rule[2])) return send(403, { code: 'FORBIDDEN_SCOPE', message: 'scope' });
      if (p === '/partner/v1/facilities') return send(200, [
        { facilityId: 'rad-nile-1', organizationId: ORG, name: 'Nile Imaging (synthetic)', timezone: 'Africa/Cairo', modalities: ['CT'], ...(this.licence ?? {}) }, // 1.39.0: licence fields only while the centre has them recorded
        { facilityId: 'rad-unlinked', organizationId: ORG, name: 'Not linked (synthetic)', timezone: 'Africa/Cairo', modalities: ['US'] }]);
      if (/\/services$/.test(p)) return send(200, [{ serviceId: 'svc-ct', facilityId: 'rad-nile-1', modality: 'CT', code: 'CT-HEAD', nameEn: 'CT head', priceMinor: 220000, currency: 'EGP', switches: { organization: true, branch: true, department: true, service: true } }]);
      if (/\/slots$/.test(p)) { if (u.searchParams.get('serviceId') !== 'svc-ct') return send(404, { code: 'NOT_FOUND', message: 'service' }); const s = new Date(Date.now() + 3 * 86400_000); s.setUTCMinutes(0, 0, 0); return send(200, [{ startsAt: s.toISOString(), endsAt: new Date(s.getTime() + 1800_000).toISOString() }]); }
      if (p === '/partner/v1/inbound/events') { if (body.organizationId !== ORG || body.source !== 'kiorly') return send(400, { code: 'INVALID_INPUT', message: 'org' }); const dup = this.inbound.some((x) => x.event.eventId === body.event.eventId); if (!dup) this.inbound.push(body); return send(202, { outcome: dup ? 'DUPLICATE_IGNORED' : 'APPLIED', eventId: body.event.eventId }); }
      if (p === '/partner/v1/bookings') {
        const hit = this.bookings.get(body.sourceRef); if (hit) return send(200, { bookingRef: hit.bookingRef, sourceRef: body.sourceRef, status: 'CONFIRMED', created: false });
        if (!this.linked.has(body.patient?.kiorlyPatientRef)) return send(409, { code: 'PATIENT_NOT_LINKED', message: 'x' });
        const got = this.inbound.find((x) => x.event.type === 'RadiologyReferralIssued' && x.event.data.referralId === body.referral.referralId);
        if (!got) return send(403, { code: 'REFERRAL_REQUIRED', message: 'x' });
        if (got.event.data.version !== body.referral.version || got.event.data.digestSha256 !== body.referral.digestSha256 || got.event.data.consentToken !== body.referral.consentToken) return send(422, { code: 'REFERRAL_NOT_VALID', message: 'x' });
        const b = { bookingRef: `RB-${this.bookings.size + 1}`, req: body }; this.bookings.set(body.sourceRef, b); return send(201, { bookingRef: b.bookingRef, sourceRef: body.sourceRef, status: 'CONFIRMED', created: true });
      }
      if (/\/cancel$/.test(p)) return send(200, { status: 'CANCELLED' });
      const m = /^\/partner\/v1\/patients\/([^/]+)\/reports(?:\/([^/]+))?$/.exec(p);
      if (m) {
        const mine = this.reports.filter((r) => r.patientRef === decodeURIComponent(m[1]!));
        if (!m[2]) return send(200, mine.map((r) => ({ reportId: r.reportId, versionNo: 1, state: 'RELEASED', accession: 'ACC-1', modality: 'CT', facilityId: u.searchParams.get('facilityId'), signedAt: new Date().toISOString() })));
        if (!mine.some((r) => r.reportId === m[2])) return send(404, { code: 'NOT_FOUND', message: 'report' });
        return send(200, { document: { centreName: 'Nile Imaging (synthetic)', accession: 'ACC-1', modality: 'CT', procedure: 'CT head', language: 'en', technique: 't', findings: 'SYNTHETIC-FINDINGS', impression: 'SYNTHETIC-IMPRESSION', versionNo: 1, kind: 'FINAL', signedBy: 'Dr Synthetic', signedAt: new Date().toISOString(), contentHash: 'c'.repeat(64), verificationCode: 'V-1', verifyUrl: 'https://verify.invalid/V-1', state: 'RELEASED' }, imagesAvailable: false });
      }
      send(404, { code: 'NOT_FOUND', message: 'x' });
    }); });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r)); this.port = (this.server.address() as any).port; return this;
  }
  get url() { return `http://127.0.0.1:${this.port}`; }
  stop() { return new Promise((r) => this.server.close(r)); }
}

describe('G-XP-01 Kiorly marketplace -> Kiorly Radiology over HTTP (flag KX_IMAGING_HTTP_ENABLED)', () => {
  let c: TestCtx; let pp: FakePassport; let rad: FakeRadiology; let regId: string;
  let ops1: Record<string, string>; let sa1: Record<string, string>; let sa2: Record<string, string>; let amira: Record<string, string>;
  const FLAG = 'kiorly.radiology_bookings';
  beforeAll(async () => { c = await createCtx(); pp = await new FakePassport().start(); rad = await new FakeRadiology().start(); });
  afterAll(async () => { await c.close(); await pp.stop(); await rad.stop(); });
  beforeEach(async () => {
    await c.reset(); c.get(PassportServiceTokens).reset(); pp.tokenCalls = 0; pp.refuse = false; rad.calls = []; rad.bookings.clear(); rad.inbound = []; rad.reports = []; rad.linked = new Set(); rad.down = false; rad.licence = null;
    process.env.KX_IMAGING_HTTP_ENABLED = 'true'; process.env.PASSPORT_SERVICE_ISSUER = pp.url; process.env.KX_SECRET_PASSPORT_KIORLY_PLATFORM_SERVICE = SECRET;
    regId = (await c.get(PartnerRegistry).upsert('radiology', undefined, { name: 'Nile Radiology (synthetic)', baseUrl: rad.url, clientKey: 'kp_rad_1', clientSecret: 'cs_rad_1_xxxxxxxxx', webhookSecret: 'whs_rad_1_xxxxxxxx' })).id;
    await c.prisma.patientProfile.create({ data: { sub: 'sub_amira', phone: '+201000000011', nameEn: 'Amira Synthetic', market: 'EG' } });
    ops1 = await c.as('ops1', { roles: ['ops_admin'] }); sa1 = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] }); sa2 = await c.as('sa2', { roles: ['super_admin', 'ops_admin'] }); amira = await c.as('sub_amira');
  });
  /** What the centre stores: the patient shares their Passport at the centre's desk and the centre redeems it with its partner credentials (passport-redeem). */
  const redeemAtCentre = async (sub: string) => {
    const who = await c.as(sub);
    const redeem = async () => {
      const token = (await c.http().post('/api/v1/me/passport/tokens').set(who).send({ purpose: 'IDENTITY_SHARE' }).expect(201)).body.token;
      const path = '/api/v1/partner/passport/redeem'; const raw = JSON.stringify({ token, providerProduct: 'RADIOLOGY' });
      const sig = signKiorlyRequest({ clientKey: 'kp_rad_1', clientSecret: 'whs_rad_1_xxxxxxxx', method: 'POST', path, body: raw });
      return c.http().post(path).set({ ...sig.headers, 'X-Kiorly-Org-Ref': regId, 'content-type': 'application/json' }).send(raw);
    };
    const first = await redeem(); expect(first.status).toBe(202);
    await c.http().post(`/api/v1/me/passport/approvals/${first.body.approvalId}`).set(who).send({ decision: 'approve' }).expect(200);
    const second = await redeem(); expect(second.status).toBe(200);
    return second.body.kiorlyPatientRef as string;
  };
  let amiraRef = '';

  afterEach(() => { delete process.env.KX_IMAGING_HTTP_ENABLED; delete process.env.PASSPORT_SERVICE_ISSUER; delete process.env.KX_SECRET_PASSPORT_KIORLY_PLATFORM_SERVICE; });

  const link = () => c.http().put('/api/v1/admin/imaging/facilities/rad-nile-1/radiology-link').set(sa1).send({ registrationId: regId, radiologyOrgId: ORG });
  const prepare = async () => {
    await link().expect(200);
    amiraRef = await redeemAtCentre('sub_amira'); rad.linked.add(amiraRef); // the centre knows the patient only by the redeemed reference
    await c.http().put(`/api/v1/admin/flags/${FLAG}/gate`).set(sa1).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    await c.http().post('/api/v1/admin/imaging/facilities/sync').set(sa1).expect(200);
    // the centre sends no licence here: a super admin records the evidence Kiorly checked (sa1), and a different person confirms the approval (sa2)
    await c.http().put('/api/v1/admin/imaging/facility-review/rad-nile-1/licence-evidence').set(sa1).send(EVIDENCE).expect(200);
    const p = (await c.http().post('/api/v1/admin/imaging/facility-review/rad-nile-1/proposals').set(sa1).send({ action: 'APPROVE' }).expect(201)).body;
    await c.http().post(`/api/v1/admin/imaging/facility-review/proposals/${p.id}/confirm`).set(sa2).expect(200);
  };
  const bookAs = async (referralId = 'rr_1') => {
    await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_amira', evidence: 'PHONE' } });
    await c.webhook('RadiologyReferralIssued', { referralId, clinicId: 'cl_1', patientRef: 'pat_amira', version: 1, modality: 'CT', priority: 'ROUTINE', issuedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 30 * 86400_000).toISOString(), digestSha256: 'b'.repeat(64), trustLevel: 'PLATFORM_ATTESTED', consentToken: 'ct_x' }, { aggregateId: referralId, aggregateType: 'RadiologyReferral' });
    const slot = (await c.http().get('/api/v1/imaging/facilities/rad-nile-1/services/svc-ct/slots').set(amira).expect(200)).body.slots[0].startsAt;
    return (await c.http().post('/api/v1/imaging/bookings').set(amira).send({ facilityId: 'rad-nile-1', serviceId: 'svc-ct', slotStartsAt: slot, referralId }).expect(201)).body;
  };

  it('2c-A: ops lists the registration\'s facilities with their organisation, links one (super admin only), a re-link needs a note, every change audited', async () => {
    const cands = (await c.http().get(`/api/v1/admin/imaging/radiology-registrations/${regId}/facilities`).set(ops1).expect(200)).body;
    expect(cands.map((f: any) => [f.facilityId, f.orgId])).toEqual([['rad-nile-1', ORG], ['rad-unlinked', ORG]]);
    await c.http().put('/api/v1/admin/imaging/facilities/rad-nile-1/radiology-link').set(ops1).send({ registrationId: regId, radiologyOrgId: ORG }).expect(403);
    await c.http().put('/api/v1/admin/imaging/facilities/rad-nile-1/radiology-link').set(sa1).send({ registrationId: 'nope', radiologyOrgId: ORG }).expect(404);
    expect((await link().expect(200)).body).toMatchObject({ facilityId: 'rad-nile-1', registrationId: regId, radiologyOrgId: ORG, unchanged: false });
    expect((await link().expect(200)).body.unchanged).toBe(true);
    expect((await c.http().put('/api/v1/admin/imaging/facilities/rad-nile-1/radiology-link').set(sa1).send({ registrationId: regId, radiologyOrgId: 'other_org' }).expect(409)).body.code).toBe('LINK_EXISTS');
    await c.http().put('/api/v1/admin/imaging/facilities/rad-nile-1/radiology-link').set(sa1).send({ registrationId: regId, radiologyOrgId: 'other_org', relink: true, note: 'centre migrated organisation' }).expect(200);
    expect((await c.prisma.auditLog.findMany({ where: { resource: 'ImagingFacilityLink' }, orderBy: { createdAt: 'asc' } })).map((a) => a.action)).toEqual(['imaging.facility_linked', 'imaging.facility_relinked']);
    expect((await c.http().get('/api/v1/admin/imaging/radiology-links').set(ops1).expect(200)).body).toEqual([expect.objectContaining({ facilityId: 'rad-nile-1', registrationName: 'Nile Radiology (synthetic)', radiologyOrgId: 'other_org' })]);
  });

  it('booking goes to the linked centre with a scoped service token and the patient pseudonym only; the referral cancellation is relayed there; tokens are cached', async () => {
    await prepare();
    expect((await c.prisma.imagingFacilityRecord.findMany()).map((r) => r.facilityId)).toEqual(['rad-nile-1']); // only linked facilities are synced
    await c.http().post('/api/v1/admin/imaging/facilities/sync').set(sa1).expect(200); // a re-sync from a centre that sends no licence keeps the recorded licence
    expect((await c.prisma.imagingFacilityRecord.findUniqueOrThrow({ where: { facilityId: 'rad-nile-1' } })).licenceNo).toBe('SYN-FAC-1');
    const b = await bookAs();
    const sent = rad.bookings.get(b.id).req;
    // close-e2e xp-05 (3 Dec 2026): the booking carries exactly the reference the centre got from the Passport redeem, keyed by the partner registration, not the org id
    expect(sent.patient).toEqual({ kiorlyPatientRef: amiraRef });
    expect(c.get(HttpImagingAdapter).pseudonym('sub_amira', regId)).toBe(amiraRef);
    expect(amiraRef).not.toBe(kiorlyPatientRef('sub_amira', null, ORG, 'RADIOLOGY'));
    expect(sent.referral).toEqual({ referralId: 'rr_1', version: 1, digestSha256: 'b'.repeat(64), consentToken: 'ct_x' }); // the centre checks it against the referral in its inbox
    expect(rad.inbound[0]).toMatchObject({ organizationId: ORG, source: 'kiorly', event: { type: 'RadiologyReferralIssued' } }); // delivered before the booking
    expect(JSON.stringify(rad.calls)).not.toContain('sub_amira');
    expect(rad.calls.find((x) => x.path === '/partner/v1/bookings')!.scope).toBe('radiology.partner.book');
    expect((await c.prisma.imagingReferral.findFirstOrThrow({ where: { referralId: 'rr_1' } })).issuedEnvelopeEnc).not.toContain('"consentToken"'); // stored encrypted (a JSON key with quotes never occurs in base64url ciphertext; 'ct_x' alone could, by chance)
    const tokenCallsAfterBook = pp.tokenCalls;
    await c.http().get('/api/v1/imaging/facilities/rad-nile-1/services/svc-ct/slots').set(amira).expect(200);
    expect(pp.tokenCalls).toBe(tokenCallsAfterBook); // the read scope token is reused
    await c.webhook('RadiologyReferralCancelled', { referralId: 'rr_1', clinicId: 'cl_1', patientRef: 'pat_amira', version: 1, reasonCode: 'CLINICAL_CHANGE', cancelledAt: new Date().toISOString() }, { aggregateId: 'rr_1', aggregateType: 'RadiologyReferral' });
    expect(rad.inbound.map((x) => x.event.type)).toEqual(['RadiologyReferralIssued', 'RadiologyReferralCancelled']);
    expect(rad.calls.some((x) => x.path === `/partner/v1/bookings/${b.id}/cancel`)).toBe(true);
    expect((await c.prisma.imagingReferral.findFirstOrThrow({ where: { referralId: 'rr_1' } })).issuedEnvelopeEnc).toBeNull(); // the consent token is not kept once the referral is withdrawn
  });

  it('read-through: /me/imaging/reports shows the centre\'s released report for the pseudonym, opens it, and another patient sees nothing; a release event naming the pseudonym finds the booking', async () => {
    await prepare(); const b = await bookAs();
    const ref = amiraRef; // the centre's own reference for the patient
    rad.reports.push({ patientRef: ref, reportId: 'rep-1' });
    const list = (await c.http().get('/api/v1/me/imaging/reports').set(amira).expect(200)).body;
    expect(list).toEqual({ items: [expect.objectContaining({ facilityId: 'rad-nile-1', reportId: 'rep-1', state: 'RELEASED' })], unavailable: [] });
    const doc = (await c.http().get('/api/v1/me/imaging/reports/rad-nile-1/rep-1').set(amira).expect(200)).body;
    expect(doc.document.impression).toBe('SYNTHETIC-IMPRESSION');
    expect((await c.http().get('/api/v1/me/imaging/reports').set(await c.as('sub_omar')).expect(200)).body.items).toEqual([]);
    expect(await c.get(ImagingService).onReportReleased({ data: { reportId: 'rep-1', patientRef: ref, contentHash: 'c'.repeat(64) } }, regId)).toBe('APPLIED');
    expect((await c.prisma.imagingBooking.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('REPORT_RELEASED');
  });

  it('licence evidence entered by ops: validated, audited with before and after, refused while a decision is pending, and its author cannot confirm the approval', async () => {
    await link().expect(200);
    await c.http().post('/api/v1/admin/imaging/facilities/sync').set(sa1).expect(200);
    const URL = '/api/v1/admin/imaging/facility-review/rad-nile-1/licence-evidence';
    for (const bad of [{ documentRef: '' }, { licenceValidUntil: 'soon' }, { radiationLicenceValidUntil: undefined }, { issuer: '' }]) expect((await c.http().put(URL).set(sa1).send({ ...EVIDENCE, ...bad }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    await c.http().put('/api/v1/admin/imaging/facility-review/nope/licence-evidence').set(sa1).send(EVIDENCE).expect(404);
    await c.http().put(URL).set(ops1).send(EVIDENCE).expect(403); // super admin only
    await c.http().put(URL).set(amira).send(EVIDENCE).expect(403);
    expect((await c.http().put(URL).set(sa1).send(EVIDENCE).expect(200)).body).toMatchObject({ licenceNo: 'SYN-FAC-1', licenceIssuer: 'Synthetic Licensing Authority', licenceSource: 'OPS_ENTRY', licenceEvidenceBy: 'sa1', effectiveVerification: 'NOT_VERIFIED' }); // evidence never verifies by itself
    const a = await c.prisma.auditLog.findFirstOrThrow({ where: { action: 'imaging.licence_evidence_recorded' } });
    expect(a.metadata).toMatchObject({ before: { licenceNo: null }, after: { licenceNo: 'SYN-FAC-1', issuer: 'Synthetic Licensing Authority', source: 'OPS_ENTRY' }, documentRef: EVIDENCE.documentRef });
    const p = (await c.http().post('/api/v1/admin/imaging/facility-review/rad-nile-1/proposals').set(sa2).send({ action: 'APPROVE' }).expect(201)).body;
    expect((await c.http().put(URL).set(sa2).send({ ...EVIDENCE, licenceNo: 'OTHER' }).expect(409)).body.code).toBe('PROPOSAL_PENDING'); // cannot change under a proposal
    expect((await c.http().post(`/api/v1/admin/imaging/facility-review/proposals/${p.id}/confirm`).set(sa1).expect(403)).body.code).toBe('EVIDENCE_ENTERER_CANNOT_CONFIRM');
    expect((await c.http().post(`/api/v1/admin/imaging/facility-review/proposals/${p.id}/confirm`).set(ops1).expect(200)).body.outcome).toBe('VERIFIED'); // a third person
    await c.http().post('/api/v1/admin/imaging/facilities/sync').set(sa1).expect(200); // the centre sends no licence: the ops entry stays
    expect(await c.prisma.imagingFacilityRecord.findUniqueOrThrow({ where: { facilityId: 'rad-nile-1' } })).toMatchObject({ licenceNo: 'SYN-FAC-1', licenceSource: 'OPS_ENTRY', verification: 'VERIFIED' });
  });

  it('contracts 1.39.0: licence fields the centre sends become the record; when the centre stops sending them they are cleared and approval refuses (absent is never proof)', async () => {
    await link().expect(200);
    rad.licence = { licenceNo: 'CEN-1', licenceValidUntil: '2031-06-30', radiationLicenceNo: 'CEN-R1', radiationLicenceValidUntil: '2031-06-30' };
    await c.http().post('/api/v1/admin/imaging/facilities/sync').set(sa1).expect(200);
    expect(await c.prisma.imagingFacilityRecord.findUniqueOrThrow({ where: { facilityId: 'rad-nile-1' } })).toMatchObject({ licenceNo: 'CEN-1', radiationLicenceNo: 'CEN-R1', licenceSource: 'RADIOLOGY_SYNC' });
    rad.licence = null;
    await c.http().post('/api/v1/admin/imaging/facilities/sync').set(sa1).expect(200);
    expect(await c.prisma.imagingFacilityRecord.findUniqueOrThrow({ where: { facilityId: 'rad-nile-1' } })).toMatchObject({ licenceNo: null, licenceValidUntil: null, radiationLicenceNo: null, licenceSource: null });
    const p = (await c.http().post('/api/v1/admin/imaging/facility-review/rad-nile-1/proposals').set(sa1).send({ action: 'APPROVE' }).expect(201)).body;
    expect((await c.http().post(`/api/v1/admin/imaging/facility-review/proposals/${p.id}/confirm`).set(sa2).expect(200)).body).toMatchObject({ status: 'REFUSED', outcome: 'LICENCE_MISSING_OR_EXPIRED' });
  });

  it('a patient the centre has not linked is refused with the centre\'s code and the referral is free again; a centre without the partner API configured is a retryable outage', async () => {
    await prepare(); rad.linked.clear();
    await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_amira', evidence: 'PHONE' } });
    await c.webhook('RadiologyReferralIssued', { referralId: 'rr_2', clinicId: 'cl_1', patientRef: 'pat_amira', version: 1, modality: 'CT', priority: 'ROUTINE', issuedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 30 * 86400_000).toISOString(), digestSha256: 'b'.repeat(64), trustLevel: 'PLATFORM_ATTESTED', consentToken: 'ct_y' }, { aggregateId: 'rr_2', aggregateType: 'RadiologyReferral' });
    const slot = (await c.http().get('/api/v1/imaging/facilities/rad-nile-1/services/svc-ct/slots').set(amira).expect(200)).body.slots[0].startsAt;
    const r = await c.http().post('/api/v1/imaging/bookings').set(amira).send({ facilityId: 'rad-nile-1', serviceId: 'svc-ct', slotStartsAt: slot, referralId: 'rr_2' });
    expect([r.status, r.body.code]).toEqual([422, 'PATIENT_NOT_LINKED']);
    expect((await c.prisma.imagingReferral.findFirstOrThrow({ where: { referralId: 'rr_2' } })).bookingId).toBeNull();
    rad.down = true;
    expect((await c.http().post('/api/v1/imaging/bookings').set(amira).send({ facilityId: 'rad-nile-1', serviceId: 'svc-ct', slotStartsAt: slot, referralId: 'rr_2' })).status).toBe(503);
  });

  it('failure paths: centre down = retryable 503 and the list marks it unavailable; service identity not configured or refused = no call; flag OFF = the mock centre', async () => {
    await prepare(); await bookAs();
    rad.down = true;
    expect((await c.http().get('/api/v1/imaging/facilities/rad-nile-1/services/svc-ct/slots').set(amira)).status).toBe(503);
    expect((await c.http().get('/api/v1/me/imaging/reports').set(amira).expect(200)).body.unavailable).toEqual(['rad-nile-1']);
    rad.down = false; c.get(PassportServiceTokens).reset(); delete process.env.KX_SECRET_PASSPORT_KIORLY_PLATFORM_SERVICE; rad.calls = [];
    expect((await c.http().get('/api/v1/imaging/facilities/rad-nile-1/services/svc-ct/slots').set(amira)).status).toBe(422);
    expect(rad.calls).toHaveLength(0);
    process.env.KX_SECRET_PASSPORT_KIORLY_PLATFORM_SERVICE = SECRET; pp.refuse = true;
    expect((await c.http().get('/api/v1/imaging/facilities/rad-nile-1/services/svc-ct/slots').set(amira)).status).toBe(503);
    delete process.env.KX_IMAGING_HTTP_ENABLED;
    expect((await c.http().post('/api/v1/admin/imaging/facilities/sync').set(sa1).expect(200)).body).toBeTruthy();
    expect((await c.prisma.imagingFacilityRecord.findMany()).map((r) => r.facilityId).sort()).toEqual(['mock-rad-1', 'mock-rad-2', 'rad-nile-1']);
  });
});
