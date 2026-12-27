import { edgeMediaPurger, type EdgeInvalidationClient } from './dental-media-purge';

const run = (c: EdgeInvalidationClient | null, org: string | undefined = 'o1') => edgeMediaPurger(c).purge(['dental-media:m1'], ['d1'], 'MEDIA_WITHDRAWN', org);
const client = (tenants: string[], fail = '') => ({ tenantsOf: jest.fn(async () => tenants), invalidate: jest.fn(async (id: string) => { if (id === fail) throw new Error('denied'); }) });

describe('V6-B06 edge media purge (no client bound)', () => {
  it('never confirms without a client, an organisation or a tenant', async () => {
    await expect(run(null)).resolves.toEqual({ confirmed: false });
    const c = client(['t1']);
    await expect(run(c, '')).resolves.toEqual({ confirmed: false });
    expect(c.invalidate).not.toHaveBeenCalled();
    await expect(run(client([]))).resolves.toEqual({ confirmed: false });
  });
  it('confirms only when every tenant was invalidated', async () => {
    const ok = client(['t1', 't2']);
    await expect(run(ok)).resolves.toEqual({ confirmed: true });
    expect(ok.invalidate.mock.calls.map((x) => x[0])).toEqual(['t1', 't2']);
    await expect(run(client(['t1', 't2'], 't2'))).resolves.toEqual({ confirmed: false });
  });
});
