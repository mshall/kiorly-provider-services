import { FakeBackend, SITE_A, provider } from '../provider-site-clinic/clinic-site.testkit';
import { clinicOfferings } from '../provider-site-clinic/clinic-site-offerings';
import { missingTranslations, validateSiteModel, presetModel } from './site-model';

// Synthetic fixtures only: the Clinic offerings against the engine's own model and translation rules.
describe('B08: binding offerings and the engine rules', () => {
  const offerings = async () => {
    const backend = new FakeBackend(); backend.scopes.set('site-a', ['clinic-1']);
    backend.providers = [provider('d1', 'clinic-1', { nameAr: 'د واحد' })];
    return clinicOfferings({ backend, listingPaused: async () => false }, { ...SITE_A, market: 'EG' });
  };
  it('a site model accepts every ref', async () => {
    const m = presetModel('CLINIC', { organizationId: 'orgA', locales: ['ar', 'en'], displayNameI18n: { ar: 'ا', en: 'A' } });
    m.pages[0]!.sections.push({ sectionId: 'sc-services', type: 'SERVICES', refs: (await offerings()).map((o) => o.ref) });
    expect(validateSiteModel(m)).toEqual([]);
  });
  it('an offering without an enabled language is reported as TRANSLATION_MISSING', async () => {
    const visit = (await offerings()).find((o) => o.label.en === 'Visit t1')!;
    expect(missingTranslations(['ar', 'en'], visit.label, 'x').map((b) => `${b.code} ${b.path}`)).toEqual(['TRANSLATION_MISSING x.ar']);
    const doctor = (await offerings()).find((o) => o.label.en === 'Dr d1')!;
    expect(missingTranslations(['ar', 'en'], doctor.label, 'x')).toEqual([]);
  });
});
