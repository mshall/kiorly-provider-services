import { PortError } from '@kiorly/platform/service-ports/service-ports-public';

/** The one Prisma call the provider-owned availability needs (kept structural so the unit test can pass a fake). */
export type AvailabilityPrisma = { provider: { count(args: { where: { market: string; status: string } }): Promise<number> } };

/**
 * AH-C3 slice 1 — provider-owned availability for standalone Business.
 *
 * When the marketplace does not serve its `availability` handle over the signed port (flags off), the bridge binds a
 * stand-in that denies every call: public search and every booking then answer 503. With no marketplace contract
 * in play the provider decides from its own live supply instead: a market with at least one LIVE provider is open.
 * It never uses Marketplace marketing/pause state to gate internal Business bookings (AH-B4 G2/G3).
 */
export function providerAvailabilityHandle(prisma: AvailabilityPrisma) {
  const live = (market: string) => prisma.provider.count({ where: { market, status: 'LIVE' } });
  return {
    async publicDecision(market: string) {
      const n = await live(market);
      return { state: n > 0 ? 'OPEN' : 'PRELAUNCH', bookingOpen: n > 0, market, source: 'provider-owned' };
    },
    async assertBookingOpen(market: string) {
      if ((await live(market)) === 0) throw new PortError(503, 'MARKET_NOT_OPEN', `no live provider in market ${market}`);
    },
  };
}
