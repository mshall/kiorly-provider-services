import { WIDGET_POLICY_DEFAULT } from './widget-policy.service';

/** Cross-repository contract: the marketplace growth config (WIDGET_POLICY PROPOSED_DEFAULT) carries the same fixture in its own spec; both must change together. */
const WIDGET_POLICY_CONTRACT = { maxOriginsPerOrg: 10, allowLocalhostOrigins: false, sessionTokenTtlSeconds: 900, maxActiveHoldsPerPhone: 3, maxActiveHoldsPerIpHash: 5, sdkCacheSeconds: 31536000 };

describe('WIDGET_POLICY fallback', () => {
  it('matches the contract fixture shared with the marketplace growth config (the widget module reads the table directly, so the copy must not drift)', () => {
    expect(WIDGET_POLICY_DEFAULT).toMatchObject(WIDGET_POLICY_CONTRACT);
  });
});
