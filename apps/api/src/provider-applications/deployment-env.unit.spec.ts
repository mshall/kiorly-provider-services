import { isProductionLikeEnv } from './deployment-env';

describe('deployment env', () => {
  it('reads KIORLY_ENV', () => { expect(isProductionLikeEnv({ KIORLY_ENV: 'prod' })).toBe(true); expect(isProductionLikeEnv({ KIORLY_ENV: 'pilot' })).toBe(true); expect(isProductionLikeEnv({ KIORLY_ENV: 'test' })).toBe(false); });
  it('is not production-like when it is not set', () => expect(isProductionLikeEnv({})).toBe(false));
});
