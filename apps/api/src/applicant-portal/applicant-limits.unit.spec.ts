import { ApplicantPortalService } from './applicant-portal.service';
import { ApplicantRateLimitGuard } from './applicant-rate-limit.guard';
import { APPLICANT_LIMITS, applicantBucketFor } from './applicant-limits';

describe('applicant route buckets', () => {
  it('maps every route family to a bucket', () => {
    const cases: [string, string, string][] = [
      ['GET', '/api/v1/applicant/me', 'read'], ['GET', '/api/v1/applicant/drafts/pad_1/documents/pdoc_1', 'read'], ['GET', '/api/v1/me/provider-applications', 'read'],
      ['POST', '/api/v1/applicant/drafts', 'start'], ['PUT', '/api/v1/applicant/drafts/pad_1', 'write'], ['POST', '/api/v1/applicant/drafts/pad_1/submit', 'write'],
      ['POST', '/api/v1/applicant/drafts/pad_1/documents', 'upload'], ['POST', '/api/v1/me/provider-applications/pap_1/documents', 'upload'],
      ['POST', '/api/v1/applicant/assist/redeem', 'redeem'], ['POST', '/api/v1/applicant/drafts/pad_1/consultant', 'consultant'],
      ['POST', '/api/v1/applicant/drafts/pad_1/consultant/proposals/p/apply', 'consultant'], ['DELETE', '/api/v1/applicant/drafts/pad_1/assists/pas_1', 'write'],
    ];
    for (const [m, p, b] of cases) expect([m, p, applicantBucketFor(m, p)]).toEqual([m, p, b]);
  });
});

describe('ApplicantPortalService.limit + guard (429 RATE_LIMITED, per person and bucket)', () => {
  const prev = process.env.RATE_LIMIT_STORE;
  beforeAll(() => { process.env.RATE_LIMIT_STORE = 'memory'; });
  afterAll(() => { if (prev === undefined) delete process.env.RATE_LIMIT_STORE; else process.env.RATE_LIMIT_STORE = prev; });
  const svc = () => new ApplicantPortalService({} as never, {} as never, {} as never, {} as never);

  it('allows the limit, refuses the next hit with Retry-After seconds, and keeps people and buckets apart', async () => {
    const s = svc(); const { limit } = APPLICANT_LIMITS.redeem;
    for (let i = 0; i < limit; i++) await s.limit('sub_a', 'redeem');
    await expect(s.limit('sub_a', 'redeem')).rejects.toMatchObject({ status: 429, response: expect.objectContaining({ code: 'RATE_LIMITED', retryAfterSec: expect.any(Number) }) });
    await s.limit('sub_b', 'redeem'); // another person
    await s.limit('sub_a', 'read'); // another bucket
  });
  it('the guard limits by the signed-in person and passes unauthenticated requests on to the auth guard', async () => {
    const s = svc(); const g = new ApplicantRateLimitGuard(s);
    const ctx = (user?: { sub: string }) => ({ switchToHttp: () => ({ getRequest: () => ({ method: 'POST', path: '/api/v1/applicant/drafts', url: '/api/v1/applicant/drafts', user }) }) }) as never;
    for (let i = 0; i < APPLICANT_LIMITS.start.limit; i++) expect(await g.canActivate(ctx({ sub: 'sub_s' }))).toBe(true);
    await expect(g.canActivate(ctx({ sub: 'sub_s' }))).rejects.toMatchObject({ status: 429 });
    expect(await g.canActivate(ctx())).toBe(true);
  });
});
