import { providerAvailabilityHandle, type AvailabilityPrisma } from './provider-availability';

const fake = (n: number): AvailabilityPrisma => ({ provider: { count: async () => n } });

describe('providerAvailabilityHandle (AH-C3 slice 1, standalone)', () => {
  it('a market with live supply is OPEN and bookable', async () => {
    const h = providerAvailabilityHandle(fake(3));
    const d = await h.publicDecision('EG');
    expect(d).toMatchObject({ state: 'OPEN', bookingOpen: true, market: 'EG', source: 'provider-owned' });
    await expect(h.assertBookingOpen('EG')).resolves.toBeUndefined();
  });
  it('a market without live supply is PRELAUNCH and assertBookingOpen refuses (503)', async () => {
    const h = providerAvailabilityHandle(fake(0));
    const d = await h.publicDecision('EG');
    expect(d).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false });
    await expect(h.assertBookingOpen('EG')).rejects.toMatchObject({ status: 503 });
  });
});
