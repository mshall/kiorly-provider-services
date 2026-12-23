import { FakeBackend, SITE_A, SITE_A_BRANCH2, SITE_B, fee, provider } from './clinic-site.testkit';
import { clinicOfferings } from './clinic-site-offerings';
import type { SiteScope } from './clinic-site.ports';

// Synthetic fixtures only.
function world() {
  const backend = new FakeBackend();
  backend.scopes.set('site-a', ['clinic-1', 'clinic-2']).set('site-a2', ['clinic-2']).set('site-b', ['clinic-9']);
  backend.providers = [
    provider('d1', 'clinic-1', { tenantId: 'org-a', nameAr: 'د واحد', clinicNameAr: 'عيادة', fees: [fee('t1', { nameAr: null, amountMinor: 77_700, depositMinor: 1_100, depositRequired: true })] }),
    provider('d2', 'clinic-1', { tenantId: 'org-a', fees: [fee('t1', { nameAr: 'زيارة' })] }),
    provider('d3', 'clinic-2', { tenantId: 'org-a' }),
    provider('paused', 'clinic-1', { status: 'PAUSED', nameEn: 'PAUSED DOCTOR' }),
    provider('delisted', 'clinic-1', { status: 'DELISTED', nameEn: 'DELISTED DOCTOR' }),
    provider('restricted', 'clinic-1', { status: 'RESTRICTED', nameEn: 'RESTRICTED DOCTOR' }),
    provider('nofee', 'clinic-1', { fees: [], nameEn: 'NOT BOOKABLE' }),
    provider('abroad', 'clinic-1', { market: 'SA', nameEn: 'OTHER MARKET' }),
    provider('other', 'clinic-9', { tenantId: 'org-b', nameEn: 'OTHER TENANT' }),
  ];
  const paused = new Set<string>();
  const run = (s: SiteScope) => clinicOfferings({ backend, listingPaused: async (org) => paused.has(org) }, { ...s, market: 'EG' });
  return { backend, paused, run };
}
const names = async (p: Promise<Array<{ label: { en?: string } }>>) => (await p).map((o) => o.label.en).sort();

describe('Clinic offerings (B08)', () => {
  it('lists published bookable visit types, practitioners and clinics of the site only', async () => {
    const w = world();
    expect(await names(w.run(SITE_A))).toEqual(['Clinic clinic-1', 'Clinic clinic-2', 'Dr d1', 'Dr d2', 'Dr d3', 'Visit t1', 'Visit t1']);
  });
  it('publishes opaque model-safe refs, one product, and no price or internal id', async () => {
    const out = await world().run(SITE_A);
    for (const o of out) { expect(o.ref).toMatch(/^[A-Za-z0-9_-]{3,64}$/); expect(Object.keys(o).sort()).toEqual(['kind', 'label', 'product', 'ref']); expect(o.product).toBe('CLINIC'); }
    expect(new Set(out.map((o) => o.ref)).size).toBe(out.length);
    expect(JSON.stringify(out.map((o) => o.label))).not.toMatch(/77700|777|1100|EGP/);
    expect(out.map((o) => o.ref).join()).not.toMatch(/clinic-1|org-a|t1\b/);
    expect((await world().run(SITE_A)).map((o) => o.ref)).toEqual(out.map((o) => o.ref));
  });
  it('keeps only the languages the listing wrote and never copies one into another', async () => {
    const out = await world().run(SITE_A);
    expect(out.find((o) => o.label.en === 'Dr d1')!.label).toEqual({ en: 'Dr d1', ar: 'د واحد' });
    expect(out.find((o) => o.label.en === 'Dr d3')!.label).toEqual({ en: 'Dr d3' });
    expect(out.find((o) => o.label.en === 'Visit t1' && o.label.ar)!.label).toEqual({ en: 'Visit t1', ar: 'زيارة' });
  });
  it('a branch site and another tenant see only their own', async () => {
    const w = world();
    expect(await names(w.run(SITE_A_BRANCH2))).toEqual(['Clinic clinic-2', 'Dr d3', 'Visit t1']);
    expect(await names(w.run(SITE_B))).toEqual(['Clinic clinic-9', 'OTHER TENANT', 'Visit t1']);
  });
  it('fails closed: unmapped site, a backend that returns out-of-scope rows, a paused listing, no name', async () => {
    const w = world();
    expect(await w.run({ siteId: 'unknown', organizationId: 'org-x', branchId: null })).toEqual([]);
    w.backend.listProviders = async () => w.backend.providers.filter((p) => p.providerId === 'other');
    expect(await w.run(SITE_A)).toEqual([]);
    const w2 = world(); w2.paused.add('org-a');
    expect(await w2.run(SITE_A)).toEqual([]);
    const w3 = world(); w3.backend.providers = [provider('x', 'clinic-1', { nameEn: null, clinicNameEn: null, fees: [fee('t1', { nameEn: null })] })];
    expect(await w3.run(SITE_A)).toEqual([]);
  });
});
