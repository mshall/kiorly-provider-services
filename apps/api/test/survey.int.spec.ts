import { signSurveyToken } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { encryptField } from '@kiorly/platform/common/crypto';
import { SurveyService } from '../src/verticals/survey.service';

/**
 * Contracts 1.63.0: the shared Kiorly survey page. A product signs an sv1 token with its webhook secret; Kiorly verifies it, records one answer and sends it to the
 * product (mock delivery here: VERTICALS_MODE=mock); the comment is cleared once delivered. SYNTHETIC registrations and tokens.
 */
describe('shared survey page (contracts 1.63.0)', () => {
  let c: TestCtx; let svc: SurveyService; let admin: { Authorization: string };
  const PH = { id: 'pr_pharmacy_survey', key: 'kp_pharm_survey', secret: 'whs_pharm_survey_0123456789' };
  const tok = (o: Partial<Parameters<typeof signSurveyToken>[1]> = {}, secret = PH.secret) => signSurveyToken(secret, { product: 'PHARMACY', clientKey: PH.key, orgRef: 'org_ph_1', orgName: 'Demo Pharmacy', surveyRef: 'fb_0001', expiresAt: new Date(Date.now() + 86_400_000), locale: 'en', ...o });
  beforeAll(async () => { c = await createCtx(); svc = c.get(SurveyService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); svc.delivered.length = 0; svc.mockFail = null; admin = await c.as('adm1', { roles: ['super_admin'] });
    await c.prisma.partnerRegistration.create({ data: { id: PH.id, kind: 'PHARMACY', name: 'Demo Pharmacy', baseUrl: 'http://127.0.0.1:1', clientKey: PH.key, clientSecretEnc: encryptField('cs_unused_0123456789'), webhookSecretEnc: encryptField(PH.secret) } });
  }, 120_000); // c.reset() truncates every table; under a loaded CI runner it exceeded the 30 s default once (run on 482996e6)

  it('shows the organisation, records one answer, sends it to the product and stops holding the comment', async () => {
    const t = tok();
    expect((await c.http().get(`/api/v1/surveys/${t}`).expect(200)).body).toMatchObject({ orgName: 'Demo Pharmacy', product: 'PHARMACY', locale: 'en', answered: false });
    expect((await c.http().post(`/api/v1/surveys/${t}`).send({ nps: 11 }).expect(400)).status).toBe(400);
    expect((await c.http().post(`/api/v1/surveys/${t}`).send({ nps: 9, comment: 'Quick and kind.' }).expect(201)).body).toEqual({ status: 'RECORDED' });
    expect(svc.delivered).toEqual([{ surveyRef: 'fb_0001', orgRef: 'org_ph_1', body: expect.objectContaining({ nps: 9, comment: 'Quick and kind.', responseId: expect.stringMatching(/^kx_sr_/) }) }]);
    expect(await c.prisma.surveyResponse.findFirst()).toMatchObject({ nps: 9, commentEnc: null, deliveredAt: expect.any(Date) });
    expect((await c.http().post(`/api/v1/surveys/${t}`).send({ nps: 3 }).expect(409)).body.code).toBe('ALREADY_ANSWERED');
    expect((await c.http().get(`/api/v1/surveys/${t}`).expect(200)).body.answered).toBe(true);
  });

  it('forged, tampered, unknown-key and expired links are refused; the Clinic signs with its own key', async () => {
    expect((await c.http().get(`/api/v1/surveys/${tok({}, 'whs_someone_else_0123456789')}`).expect(404)).body.code).toBe('SURVEY_INVALID');
    expect((await c.http().get(`/api/v1/surveys/${tok({ clientKey: 'kp_unknown' })}`).expect(404)).body.code).toBe('SURVEY_INVALID');
    expect((await c.http().get('/api/v1/surveys/sv1garbage').expect(404)).body.code).toBe('SURVEY_INVALID');
    const t = tok(); const forged = t.slice(0, 10) + (t[10] === 'A' ? 'B' : 'A') + t.slice(11);
    expect((await c.http().get(`/api/v1/surveys/${forged}`).expect(404)).body.code).toBe('SURVEY_INVALID');
    expect((await c.http().get(`/api/v1/surveys/${tok({ expiresAt: new Date(Date.now() - 1000) })}`).expect(410)).body.code).toBe('SURVEY_EXPIRED');
    const clinic = signSurveyToken('kx_dev_webhook_secret', { product: 'PHYSIO', clientKey: 'kx_dev_client', orgRef: 'clinic_org_1', orgName: 'Demo Physio', surveyRef: 'fb_c1', expiresAt: new Date(Date.now() + 86_400_000) });
    expect((await c.http().get(`/api/v1/surveys/${clinic}`).expect(200)).body).toMatchObject({ orgName: 'Demo Physio', product: 'PHYSIO' });
  });

  it('the product down: the answer is kept (comment encrypted) and delivered by the retry job; a refusal for good also clears the comment; flag off shows nothing', async () => {
    svc.mockFail = 'DOWN';
    await c.http().post(`/api/v1/surveys/${tok({ surveyRef: 'fb_down' })}`).send({ nps: 4, comment: 'Long wait.' }).expect(201);
    const row = await c.prisma.surveyResponse.findFirstOrThrow({ where: { surveyRef: 'fb_down' } });
    expect(row).toMatchObject({ deliveredAt: null, attempts: 1, commentEnc: expect.any(String) });
    expect(row.commentEnc).not.toContain('Long wait');
    svc.mockFail = null;
    expect(await svc.retryPending()).toEqual({ tried: 1, delivered: 1 });
    expect(await c.prisma.surveyResponse.findFirstOrThrow({ where: { surveyRef: 'fb_down' } })).toMatchObject({ commentEnc: null, deliveredAt: expect.any(Date) });
    svc.mockFail = 'ALREADY_ANSWERED';
    await c.http().post(`/api/v1/surveys/${tok({ surveyRef: 'fb_gone' })}`).send({ nps: 7, comment: 'x' }).expect(201);
    expect(await c.prisma.surveyResponse.findFirstOrThrow({ where: { surveyRef: 'fb_gone' } })).toMatchObject({ commentEnc: null, deliveredAt: expect.any(Date), lastError: 'ALREADY_ANSWERED' });
    await c.http().put('/api/v1/admin/flags/kiorly.survey_page/values').set(admin).send({ scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1', emergency: true }).expect(200);
    expect((await c.http().get(`/api/v1/surveys/${tok()}`).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.survey_page' });
  });
});
