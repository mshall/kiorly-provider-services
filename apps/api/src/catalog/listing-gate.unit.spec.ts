import { listingShown } from './listing-gate';

describe('listingShown (the organisation listing gate decision shared by the by-id and profile surfaces)', () => {
  it('shows an effectively ON listing', () => { expect(listingShown({ effective: true, reason: 'ON' })).toBe(true); });
  it('shows a listing whose flag is off only because its dependency is off, as search does', () => { expect(listingShown({ effective: false, reason: 'DEPENDENCY_OFF' })).toBe(true); });
  it('hides an organisation that switched it off, whatever the other reasons', () => {
    for (const reason of ['OFF_ORG', 'OFF_MARKET', 'AWAITING_GATE', undefined, null]) expect(listingShown({ effective: false, reason })).toBe(false);
  });
});
