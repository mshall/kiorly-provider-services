import { FixtureDentalBackend, SITE_A, SITE_A_B2, SITE_B, T0, service } from './dental-site.testkit';
import { dentalOfferings } from './dental-site-offerings';
import { MarketplaceDentalBackend } from './marketplace-dental-backend';

// Synthetic fixtures only.
const world = () => new FixtureDentalBackend(() => T0);
const names = async (b: FixtureDentalBackend, s = SITE_A) => (await dentalOfferings(b, s)).map((o) => o.label.en);

describe('Dental offerings (B08)', () => {
  it('lists public bookable services, approved practitioners and branches, with no price or id', async () => {
    const out = await dentalOfferings(world(), SITE_A);
    const en = out.map((o) => o.label.en);
    expect(en).toEqual(expect.arrayContaining(['Consultation', 'Follow-up', 'Dr Sample One', 'Branch b1', 'Branch b2']));
    for (const hidden of ['Hidden service', 'Implant session', 'Urgent appointment request', 'Dr Sample Two', 'Dr Sample Three']) expect(en).not.toContain(hidden);
    for (const o of out) { expect(o.ref).toMatch(/^[A-Za-z0-9_-]{3,64}$/); expect(Object.keys(o).sort()).toEqual(['kind', 'label', 'product', 'ref']); }
    expect(JSON.stringify(out)).not.toMatch(/40000|EGP|svc-|org-a/);
  });
  it('a paused service disappears; branch and tenant scope hold', async () => {
    const b = world();
    b.P('org-a').facility.services.push(service({ serviceRef: 'svc-paused', label: { en: 'Paused one' }, paused: true }), service({ serviceRef: 'svc-b1', label: { en: 'Only b1' }, branchIds: ['b1'] }));
    expect(await names(b)).not.toContain('Paused one');
    expect(await names(b)).toContain('Only b1');
    expect(await names(b, SITE_A_B2)).not.toContain('Only b1');
    expect(await names(b, SITE_A_B2)).not.toContain('Branch b1');
    expect(await dentalOfferings(b, { ...SITE_B, organizationId: 'org-a' })).toEqual([]);
  });
  it('the production backend has no published practice facts yet, so it lists nothing and invents nothing', async () => {
    const db = { identityMapping: { findFirst: async () => ({ localId: 'o1', sourceOrgRef: '' }), findMany: async () => [{ localId: 'b1' }] } };
    const prod = new MarketplaceDentalBackend(db as never, {} as never, {} as never);
    expect(await dentalOfferings(prod, SITE_A)).toEqual([]);
  });
});
