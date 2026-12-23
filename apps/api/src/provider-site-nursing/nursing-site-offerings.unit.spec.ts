import { presetModel, validateSiteModel } from '../provider-sites/site-model';
import { parseRef } from './nursing-site-core';
import { nursingOfferings } from './nursing-site-offerings';
import { BRANCH_SITE, FakeNursingBackend, SITE, provider } from './nursing-site.testkit';
import type { SiteScope } from './nursing-site.ports';

// Synthetic fixtures only.
function world() {
  const b = new FakeNursingBackend();
  b.providers = [
    provider({ providerId: 'n1', nameEn: 'Nursing One', nameAr: 'تمريض واحد' }),
    provider({ providerId: 'n2', nameEn: 'Giza Nursing' }, 'org-n1', 'br-giza'),
    provider({ providerId: 'paused', nameEn: 'PAUSED', status: 'PAUSED' }),
    provider({ providerId: 'abroad', nameEn: 'ABROAD', market: 'SA' }),
    provider({ providerId: 'none', nameEn: 'NO VISITS', services: [] }),
    provider({ providerId: 'x', nameEn: 'OTHER TENANT' }, 'org-n2'),
  ];
  return b;
}
const run = (b: FakeNursingBackend, s: SiteScope) => nursingOfferings(b, { ...s, market: 'EG' });

describe('Nursing offerings (B08b)', () => {
  it('lists only LIVE, same-market providers with a home visit, with model-safe refs and no price', async () => {
    const out = await run(world(), SITE);
    expect(out.map((o) => o.label.en).sort()).toEqual(['Giza Nursing', 'Nursing One']);
    for (const o of out) { expect(o.ref).toMatch(/^nu-[A-Za-z0-9_-]{32}$/); expect(Object.keys(o).sort()).toEqual(['kind', 'label', 'product', 'ref']); expect(parseRef(o.ref)).toBeNull(); }
    const m = presetModel('NURSING', { organizationId: 'orgN', displayNameI18n: { en: 'N', ar: 'ت' } });
    m.pages[0]!.sections.push({ sectionId: 'sc-services', type: 'SERVICES', refs: out.map((o) => o.ref) });
    expect(validateSiteModel(m)).toEqual([]);
  });
  it('a branch site sees only its branch; an unknown organisation sees nothing', async () => {
    expect((await run(world(), BRANCH_SITE)).map((o) => o.label.en)).toEqual(['Giza Nursing']);
    expect(await run(world(), { siteId: 'z', organizationId: 'org-z', branchId: null })).toEqual([]);
  });
});
