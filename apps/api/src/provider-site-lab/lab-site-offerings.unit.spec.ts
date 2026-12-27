import { CATALOG, FakeLab } from './lab-site.testkit';
import { labOfferings } from './lab-site-offerings';

// Synthetic fixtures only.
const A = { siteId: 'site-a', organizationId: 'org-a', branchId: null };
function world() {
  const lab = new FakeLab();
  lab.scopes.set('site-a', { registrationId: 'reg-a', labIds: ['lab-1', 'lab-2'], labNames: { 'lab-1': { en: 'Lab One', ar: null }, 'lab-2': { en: 'Lab Two', ar: null } } });
  for (const l of ['lab-1', 'lab-2', 'lab-9']) lab.catalog.set(l, CATALOG(l));
  lab.catalog.set('lab-9', [{ ...CATALOG('lab-9')[0]!, code: 'SECRET', name: 'OTHER TENANT TEST' }]);
  return lab;
}

describe('Lab offerings (B08)', () => {
  it('lists each published test once across branches, plus branches, with no price or code', async () => {
    const out = await labOfferings(world(), A);
    const en = out.map((o) => o.label.en);
    expect(en.filter((x) => x === 'Complete Blood Count')).toHaveLength(1);
    expect(en).toEqual(expect.arrayContaining(['Lab One', 'Lab Two', 'TSH']));
    for (const o of out) { expect(o.ref).toMatch(/^[A-Za-z0-9_-]{3,64}$/); expect(Object.keys(o).sort()).toEqual(['kind', 'label', 'product', 'ref']); }
    expect(out.find((o) => o.label.en === 'Complete Blood Count')!.label).toEqual({ en: 'Complete Blood Count', ar: 'صورة دم كاملة' });
    expect(out.find((o) => o.label.en === 'Lab One')!.label).toEqual({ en: 'Lab One' });
    expect(JSON.stringify(out)).not.toMatch(/15000|HBA1C|lab-1|OTHER TENANT/);
  });
  it('fails closed: booking off, no lab, partner failure, rows of another branch', async () => {
    const off = world(); off.bookingsOn = false;
    expect(await labOfferings(off, A)).toEqual([]);
    expect(await labOfferings(world(), { siteId: 'nobody', organizationId: 'org-x', branchId: null })).toEqual([]);
    const down = world(); down.tests = async () => { throw new Error('partner down'); };
    expect(await labOfferings(down, A)).toEqual([]);
    const leak = world(); leak.tests = async () => leak.catalog.get('lab-9')!;
    expect((await labOfferings(leak, A)).map((o) => o.label.en)).toEqual([]);
  });
});
