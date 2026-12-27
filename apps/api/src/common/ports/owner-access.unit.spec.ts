jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // only the injection token is needed; the real one pulls ESM-only Nest into a unit run
import { PROVIDER_OWNED_ACCESS, PROVIDER_OWNED_ACCESS_OPS, buildAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { OWNER_ACCESS_PROVIDERS } from '../../booking/owner-reads.providers';

const ALL = ['findMany', 'findFirst', 'findUnique', 'findUniqueOrThrow', 'count', 'groupBy', 'aggregate', 'create', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'];
const delegate = () => Object.fromEntries(ALL.map((o) => [o, jest.fn(async () => ({ op: o }))]));
const prismaFor = (ops: Record<string, readonly string[]>) => Object.fromEntries(Object.keys(ops).map((k) => [k, delegate()])) as never;

describe.each([
  ['PROVIDER_OWNED_ACCESS', PROVIDER_OWNED_ACCESS, PROVIDER_OWNED_ACCESS_OPS, OWNER_ACCESS_PROVIDERS],
] as const)('%s', (_n, token, ops, providers) => {
  it('is bound by the owning zone and builds one accessor per table', () => {
    const p = providers.find((x) => (x as { provide: symbol }).provide === token) as unknown as { useFactory: (db: unknown) => Record<string, unknown> };
    expect(Object.keys(p.useFactory(prismaFor(ops))).sort()).toEqual(Object.keys(ops).sort());
  });

  it('exposes exactly the listed operations, on the root client or on the caller transaction', async () => {
    const root = prismaFor(ops) as Record<string, Record<string, jest.Mock>>; const tx = prismaFor(ops) as Record<string, Record<string, jest.Mock>>;
    const access = buildAccess(root as never, ops) as unknown as Record<string, (db?: unknown) => Record<string, (a: unknown) => Promise<unknown>>>;
    for (const [table, list] of Object.entries(ops)) {
      expect(Object.keys(access[table]!()).sort()).toEqual([...list].sort());
      expect(access[table]!()['deleteMany' === (list[0] as string) ? 'x' : 'groupBy']).toBeUndefined(); // groupBy is never granted in write groups
      const op = list[0]!;
      await access[table]!()[op]!({ where: { a: 1 } });
      expect(root[table]![op]).toHaveBeenCalledWith({ where: { a: 1 } });
      await access[table]!(tx)[op]!({ where: { b: 2 } });
      expect(tx[table]![op]).toHaveBeenCalledWith({ where: { b: 2 } });
      expect(root[table]![op]).toHaveBeenCalledTimes(1); // the transaction call did not touch the root client
    }
  });
});
