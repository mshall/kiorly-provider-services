jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // the real one pulls ESM-only Nest into a unit run; only the injection token is needed here
import { BOOKING_INTENT_TX, PROVIDER_INDEX_WRITES, PROVIDER_OWNED_DELEGATES, READ_OPS, readViews, type BookingIntentTxPort, type ProviderIndexWritePort } from '@kiorly/platform/common/ports/owner-reads.port';
import { OWNER_READ_PROVIDERS_2 } from '../../booking/owner-reads.providers';

const fakeDelegate = () => ({ findMany: jest.fn(async () => [1]), findFirst: jest.fn(), findUnique: jest.fn(), count: jest.fn(async () => 2), groupBy: jest.fn(), aggregate: jest.fn(), update: jest.fn(), updateMany: jest.fn(async () => ({ count: 4 })), create: jest.fn(), delete: jest.fn() });
const fakePrisma = (names: readonly string[]) => Object.fromEntries(names.map((n) => [n, fakeDelegate()])) as never;
const factory = (token: symbol, list = OWNER_READ_PROVIDERS_2) => (list.find((p) => (p as { provide: symbol }).provide === token) as unknown as { useFactory: (p: unknown) => any }).useFactory;

describe('owner read ports, batch 2', () => {
  it('PROVIDER_OWNED_READS exposes one read-only view per delegate', async () => {
    for (const names of [PROVIDER_OWNED_DELEGATES]) {
      const prisma = fakePrisma(names);
      const views = readViews(prisma, names as never) as Record<string, Record<string, unknown>>;
      expect(Object.keys(views).sort()).toEqual([...names].sort());
      for (const n of names) {
        expect(Object.keys(views[n]!).sort()).toEqual([...READ_OPS].sort());
        expect(views[n]!['updateMany']).toBeUndefined();
      }
      expect(await (views[names[0]!]!['findMany'] as () => Promise<unknown>)()).toEqual([1]);
    }
  });

  it('BOOKING_INTENT_TX runs on the caller transaction when given, else on the root client', async () => {
    const root = { bookingIntent: fakeDelegate() }; const tx = { bookingIntent: fakeDelegate() };
    const port = factory(BOOKING_INTENT_TX)(root) as BookingIntentTxPort;
    expect(await port.updateMany(tx as never, { where: { id: 'b' }, data: { acquisitionOrigin: 'X' } as never })).toEqual({ count: 4 });
    expect(tx.bookingIntent.updateMany).toHaveBeenCalledWith({ where: { id: 'b' }, data: { acquisitionOrigin: 'X' } });
    expect(root.bookingIntent.updateMany).not.toHaveBeenCalled();
    expect(await port.count(undefined, { where: { sub: 's' } })).toBe(2);
    expect(root.bookingIntent.count).toHaveBeenCalledWith({ where: { sub: 's' } });
  });

  it('PROVIDER_INDEX_WRITES forwards updateMany to the provider table', async () => {
    const root = { provider: fakeDelegate() };
    const port = factory(PROVIDER_INDEX_WRITES)(root) as ProviderIndexWritePort;
    expect(await port.updateMany({ where: { id: { in: ['p'] } }, data: { nextSlotAt: null } })).toEqual({ count: 4 });
    expect(root.provider.updateMany).toHaveBeenCalledTimes(1);
  });
});
