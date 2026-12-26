import fs from 'node:fs';
import path from 'node:path';
import { VerticalBookingStore } from './vertical-booking-store';

/**
 * P5 contract step (W602): the vertical booking seam has ONE store, the provider's own table. In-memory delegate, SYNTHETIC, no database.
 * The Marketplace copy is quarantined by P5a and dropped by P5b: a mirror write or an OFF-path read would be a hidden reader or writer of a relation that must not exist.
 */
describe('VerticalBookingStore (own table only)', () => {
  const own = { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn(), updateMany: jest.fn() };

  it('every operation goes to the provider\'s own delegate and nowhere else', async () => {
    const s = new VerticalBookingStore({ verticalBooking: own } as never);
    const vb = await s.vb();
    expect(vb).toBe(own);
  });

  it('has no Marketplace-bound member: no kill switch, no mirror, no registration of a Marketplace path', () => {
    const s = new VerticalBookingStore({ verticalBooking: own } as never) as unknown as Record<string, unknown>;
    for (const k of ['useMarketplace', 'owned', 'mirrorFailures', 'market', 'mirror']) expect(s[k]).toBeUndefined();
    expect(VerticalBookingStore.length).toBe(1); // the constructor takes the database client only (no flag service, no Marketplace handle)
  });
});

describe('no code path reaches the Marketplace copy of the vertical booking table (P5 gate G3, provider side)', () => {
  const SRC = path.resolve(__dirname, '..');
  const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : /\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name) ? [path.join(d, e.name)] : []));
  const FORBIDDEN = [/marketAccess\s*\.\s*verticalBooking/, /marketOwned\s*\.\s*verticalBooking/, /marketplaceAccess\s*\.\s*verticalBooking/, /useMarketplace/, /vertical_booking_owned_store/, /OWNED_STORE_FLAG/];

  it('no non-spec source file uses the Marketplace access or read view for the table, a registration of one, or the retired kill switch', () => {
    const hits = files(SRC).flatMap((f) => FORBIDDEN.filter((re) => re.test(fs.readFileSync(f, 'utf8'))).map((re) => `${path.relative(SRC, f)}: ${re.source}`));
    expect(hits).toEqual([]);
  });

  it('the guard can fail: planted forms are all caught', () => {
    const planted = ['this.marketAccess.verticalBooking()', 'this.marketOwned.verticalBooking.groupBy(a)', 'store.useMarketplace(() => x)', "isEnabled('kiorly.vertical_booking_owned_store')", 'OWNED_STORE_FLAG'];
    for (const text of planted) expect(FORBIDDEN.some((re) => re.test(text))).toBe(true);
  });
});
