import { presetModel, validateSiteModel } from '../provider-sites/site-model';
import { parseRef } from './pharmacy-site-core';
import { pharmacyOfferings } from './pharmacy-site-offerings';
import type { PharmacyBackend } from './pharmacy-site.ports';

// Synthetic fixtures only.
const SITE = { siteId: 'site-p', organizationId: 'org-p', branchId: null };
const rows = [{ branchId: 'br-1', nameEn: 'First branch', nameAr: 'الفرع الأول' }, { branchId: 'br-2', nameEn: '', nameAr: null }, { branchId: 'br-other', nameEn: 'OTHER TENANT', nameAr: null }];
const backend = (branchIds: string[]) => ({ scope: async () => ({ registrationId: 'reg', branchIds }), branches: async () => rows }) as unknown as Pick<PharmacyBackend, 'scope' | 'branches'>;

describe('Pharmacy offerings (B08b)', () => {
  it('refs are accepted by the site model and are not adapter refs', async () => {
    const out = await pharmacyOfferings(backend(['br-1', 'br-2']), SITE);
    expect(out).toEqual([{ ref: expect.stringMatching(/^ph-[A-Za-z0-9_-]{32}$/), product: 'PHARMACY', kind: 'BRANCH', label: { en: 'First branch', ar: 'الفرع الأول' } }]);
    const m = presetModel('PHARMACY', { organizationId: 'orgP', displayNameI18n: { en: 'P', ar: 'ص' } });
    m.pages[0]!.sections.push({ sectionId: 'sc-branches', type: 'BRANCHES', refs: out.map((o) => o.ref) });
    expect(validateSiteModel(m)).toEqual([]);
    expect(parseRef(out[0]!.ref)).toBeNull();
  });
  it('the old adapter-style ref is still refused by the model', () => {
    const m = presetModel('PHARMACY', { organizationId: 'orgP', displayNameI18n: { en: 'P', ar: 'ص' } });
    m.pages[0]!.sections.push({ sectionId: 'sc-branches', type: 'BRANCHES', refs: ['ph-branch:br-1'] });
    expect(validateSiteModel(m).map((i) => i.code)).toEqual(['BAD_ID']);
  });
  it('fails closed: no branch in scope, out-of-scope rows, a nameless branch', async () => {
    expect(await pharmacyOfferings(backend([]), SITE)).toEqual([]);
    expect(await pharmacyOfferings(backend(['br-2']), SITE)).toEqual([]);
    expect(JSON.stringify(await pharmacyOfferings(backend(['br-1']), SITE))).not.toContain('OTHER TENANT');
  });
});
