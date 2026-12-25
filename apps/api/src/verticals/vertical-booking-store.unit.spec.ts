import { VerticalBookingStore, OWNED_STORE_FLAG } from './vertical-booking-store';

/** D09 wave 6 P4 (W528): the vertical booking seam. Plain in-memory delegates, SYNTHETIC rows, no database. */
type Row = { id: string; holdRef: string; status: string };
const fakeDelegate = (rows: Map<string, Row>, opts: { failWrites?: boolean } = {}) => {
  const calls: string[] = [];
  const d = {
    calls,
    findFirst: async () => { calls.push('findFirst'); return [...rows.values()][0] ?? null; },
    findMany: async () => { calls.push('findMany'); return [...rows.values()]; },
    findUnique: async () => { calls.push('findUnique'); return [...rows.values()][0] ?? null; },
    upsert: async (a: { where: { id?: string; holdRef?: string }; update: object; create: Row }) => { calls.push('upsert'); if (opts.failWrites) throw Object.assign(new Error('denied'), { code: 'MARKETPLACE_HANDLE_UNAVAILABLE' }); const id = a.where.id ?? a.create.id; const r = { ...(rows.get(id) ?? a.create), ...a.update } as Row; rows.set(id, r); return r; },
    update: async (a: { where: { id: string }; data: object }) => { calls.push('update'); if (opts.failWrites) throw new Error('denied'); const r = { ...rows.get(a.where.id)!, ...a.data } as Row; rows.set(a.where.id, r); return r; },
    updateMany: async (a: { data: object }) => { calls.push('updateMany'); if (opts.failWrites) throw new Error('denied'); for (const [k, v] of rows) rows.set(k, { ...v, ...a.data } as Row); return { count: rows.size }; },
  };
  return d;
};
const make = (on: boolean, own: ReturnType<typeof fakeDelegate>, market: ReturnType<typeof fakeDelegate>) => {
  const asked: string[] = [];
  const flags = { isEnabled: async (k: string) => { asked.push(k); return on; } };
  const s = new VerticalBookingStore({ verticalBooking: own } as never, flags as never);
  s.useMarketplace(() => market as never);
  return { s, asked };
};
const R = (): Row => ({ id: 'kx_vb_1', holdRef: 'h1', status: 'HELD' });

describe('VerticalBookingStore', () => {
  it('flag ON: reads and writes go to the own table first, every write is mirrored to the Marketplace copy, reads are never mirrored', async () => {
    const own = fakeDelegate(new Map()); const mrows = new Map<string, Row>(); const market = fakeDelegate(mrows);
    const { s, asked } = make(true, own, market);
    const vb = await s.vb();
    await vb.upsert({ where: { holdRef: 'h1' }, update: {}, create: R() } as never);
    await vb.update({ where: { id: 'kx_vb_1' }, data: { status: 'CONFIRMED' } } as never);
    await vb.updateMany({ where: {}, data: { status: 'EXPIRED' } } as never);
    await vb.findMany({} as never); await vb.findFirst({} as never); await vb.findUnique({} as never);
    expect(own.calls).toEqual(['upsert', 'update', 'updateMany', 'findMany', 'findFirst', 'findUnique']);
    expect(market.calls).toEqual(['upsert', 'upsert', 'updateMany']);
    expect(mrows.get('kx_vb_1')).toMatchObject({ status: 'EXPIRED' });
    expect(asked.every((k) => k === OWNED_STORE_FLAG)).toBe(true);
  });

  it('flag OFF: the Marketplace access is the primary (the previous behaviour), every write is mirrored to the own table', async () => {
    const orows = new Map<string, Row>(); const own = fakeDelegate(orows); const market = fakeDelegate(new Map());
    const { s } = make(false, own, market);
    const vb = await s.vb();
    await vb.upsert({ where: { holdRef: 'h1' }, update: {}, create: R() } as never);
    await vb.findMany({} as never);
    expect(market.calls).toEqual(['upsert', 'findMany']);
    expect(own.calls).toEqual(['upsert']);
    expect(orows.get('kx_vb_1')).toMatchObject({ holdRef: 'h1' });
  });

  it('a failing mirror never fails the operation, is counted per kind and direction, and is logged once without a value', async () => {
    const own = fakeDelegate(new Map()); const market = fakeDelegate(new Map(), { failWrites: true });
    const { s } = make(true, own, market);
    const warn = jest.spyOn((s as unknown as { log: { warn: (m: string) => void } }).log, 'warn').mockImplementation(() => undefined);
    const vb = await s.vb();
    await expect(vb.upsert({ where: { holdRef: 'h1' }, update: {}, create: R() } as never)).resolves.toMatchObject({ id: 'kx_vb_1' });
    await vb.upsert({ where: { holdRef: 'h2' }, update: {}, create: { ...R(), id: 'kx_vb_2', holdRef: 'h2' } } as never);
    await expect(vb.update({ where: { id: 'kx_vb_1' }, data: { status: 'RELEASED' } } as never)).resolves.toMatchObject({ status: 'RELEASED' });
    expect(s.mirrorFailures).toEqual({ 'upsert:to-marketplace': 2, 'update:to-marketplace': 1 });
    expect(warn).toHaveBeenCalledTimes(2); // once per kind
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/kx_vb_|h1|h2/);
  });

  it('a failing PRIMARY write fails the operation (the kill-switch path answers exactly like before)', async () => {
    const own = fakeDelegate(new Map()); const market = fakeDelegate(new Map(), { failWrites: true });
    const { s } = make(false, own, market);
    await expect((await s.vb()).update({ where: { id: 'x' }, data: {} } as never)).rejects.toThrow('denied');
    expect(own.calls).toEqual([]);
  });

  it('without a registered Marketplace path the OFF switch answers a typed 503 and ON simply has no mirror', async () => {
    const own = fakeDelegate(new Map());
    const s = new VerticalBookingStore({ verticalBooking: own } as never, { isEnabled: async () => false } as never);
    await expect(s.vb().then((v) => v.findMany({} as never))).rejects.toMatchObject({ status: 503, code: 'MARKETPLACE_HANDLE_UNAVAILABLE' });
    const on = new VerticalBookingStore({ verticalBooking: own } as never, { isEnabled: async () => true } as never);
    await expect((await on.vb()).upsert({ where: { holdRef: 'h1' }, update: {}, create: R() } as never)).resolves.toMatchObject({ id: 'kx_vb_1' });
    expect(on.mirrorFailures).toEqual({ 'upsert:to-marketplace': 1 });
  });
});
