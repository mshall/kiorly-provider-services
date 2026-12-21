import { MockImagingAdapter } from './imaging-mock.adapter';

/** The mock centre must be able to book every slot it offers, whatever the time of day the search starts from (CI failed with 409 when it ran just before midnight UTC). */
describe('MockImagingAdapter slots', () => {
  const adapter = new MockImagingAdapter();
  const day = 86_400_000;

  it('offers only opening hours, and each offered slot is found again when searched from its own start', async () => {
    const midnight = Date.UTC(2027, 0, 10);
    for (let minute = 0; minute < 24 * 60; minute += 15) {
      const from = new Date(midnight + minute * 60_000);
      const offered = await adapter.slots('mock-rad-1', 'mock-svc-ct', from.toISOString(), new Date(from.getTime() + 2 * day).toISOString());
      expect(offered.length).toBeGreaterThan(0);
      for (const slot of offered) {
        const start = new Date(slot.startsAt);
        expect(start.getTime()).toBeGreaterThanOrEqual(from.getTime());
        expect(start.getUTCHours()).toBeGreaterThanOrEqual(9);
        expect(start.getUTCHours()).toBeLessThan(15);
      }
      const first = offered[0]!;
      const again = await adapter.slots('mock-rad-1', 'mock-svc-ct', first.startsAt, new Date(new Date(first.startsAt).getTime() + 30 * 60_000).toISOString());
      expect(again.map((s) => s.startsAt)).toContain(first.startsAt);
    }
  });
});
