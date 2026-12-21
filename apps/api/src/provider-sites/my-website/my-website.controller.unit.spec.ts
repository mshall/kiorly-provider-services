import { ApiError } from '@kiorly/platform/common/errors';
import { SitesError, type SitesErrorCode } from '../provider-sites.service';
import { MyWebsiteGuard, mapSitesError } from './my-website.controller';

const status = (c: SitesErrorCode): number => { try { mapSitesError(new SitesError(c, 'x')); } catch (e) { return (e as ApiError).getStatus(); } return 0; };
describe('My Website HTTP surface', () => {
  const old = process.env.PROVIDER_SITES_ENABLED;
  afterEach(() => { if (old === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = old; });
  it('is off unless PROVIDER_SITES_ENABLED is true', () => {
    delete process.env.PROVIDER_SITES_ENABLED; expect(() => new MyWebsiteGuard().canActivate()).toThrow(/not enabled/);
    process.env.PROVIDER_SITES_ENABLED = 'true'; expect(new MyWebsiteGuard().canActivate()).toBe(true);
  });
  it('maps engine errors to the right status; unknown and foreign sites are both 404, a revoked role is 403, a lost race is 409, blockers are 422', () => {
    expect(status('SITE_NOT_FOUND')).toBe(404); expect(status('PERMISSION_REVOKED')).toBe(403); expect(status('FORBIDDEN')).toBe(403); expect(status('VERSION_CONFLICT')).toBe(409);
    expect(status('PUBLISH_BLOCKED')).toBe(422); expect(status('UNSUPPORTED')).toBe(422); expect(status('MODEL_INVALID')).toBe(400); expect(status('NEEDS_REVIEW')).toBe(409);
  });
  it('lets foreign errors through unchanged', () => { const e = new Error('boom'); expect(() => mapSitesError(e)).toThrow(e); });
});
