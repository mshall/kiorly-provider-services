import { CatalogService } from './catalog.service';

/**
 * Catalogue copy surfaces (P3 row 2): /specialties and /care-types keep their ar/en payload while platform.i18n_fr /
 * platform.i18n_es are OFF. Only when those launch-locked flags evaluate ON are the additive MACHINE_DRAFT fr/es labels present.
 */
function svc(flagsOn: { fr?: boolean; es?: boolean }, subset: Array<{ code: string; nameEn: string; nameAr: string }> | null = null) {
  const flags = {
    isEnabled: async (key: string) => (key === 'platform.i18n_fr' ? flagsOn.fr === true : key === 'platform.i18n_es' ? flagsOn.es === true : false),
    evaluate: async () => ({ effective: false, reason: 'OFF', scope: 'GLOBAL' }),
  };
  const prisma = { provider: { groupBy: async () => [], count: async () => 0, findMany: async () => [] } }; // findMany: the org listing gate (G01 S12-R024) looks up the LIVE tenants of the market
  const markets = { enabledSpecialties: async () => subset };
  return new CatalogService(prisma as never, {} as never, flags as never, markets as never, {} as never, {} as never);
}

describe('catalog fr/es labels behind the launch-locked language gate', () => {
  it('OFF: specialties stay the 36 { code, en, ar } items with no fr/es fields; care types have only labelEn/labelAr', async () => {
    const c = svc({});
    const specs = await c.specialties();
    expect(specs).toHaveLength(36);
    for (const s of specs) { expect(Object.keys(s).sort()).toEqual(['ar', 'code', 'en']); expect('fr' in s).toBe(false); expect('es' in s).toBe(false); }
    const ct = await c.careTypes('EG');
    expect(ct.map((x) => x.code)).toEqual(['DOCTORS', 'PHYSIOTHERAPY', 'HOME_NURSING']);
    for (const x of ct) { expect('labelFr' in x).toBe(false); expect('labelEs' in x).toBe(false); expect(x.labelEn).toBeTruthy(); expect(x.labelAr).toBeTruthy(); }
  });

  it('ON: specialties add fr/es MACHINE_DRAFT labels and keep the approved en/ar labels unchanged', async () => {
    const c = svc({ fr: true, es: true });
    const specs = await c.specialties();
    expect(specs).toHaveLength(36);
    const derm = specs.find((s) => s.code === 'dermatology')!;
    expect(derm).toMatchObject({ en: 'Dermatology', fr: 'Dermatologie', es: 'Dermatología' });
    for (const s of specs) { expect(s.fr).toBeTruthy(); expect(s.es).toBeTruthy(); expect(s.fr).not.toBe(s.en); expect(s.es).not.toBe(s.en); expect(s.ar).toBeTruthy(); }
  });

  it('respects a partial gate (fr ON, es OFF) and overlays fr/es on a market-chosen specialty subset by code', async () => {
    const subset = [{ code: 'dentistry', nameEn: 'Dentistry (market)', nameAr: 'أسنان السوق' }];
    const frOnly = await svc({ fr: true }, subset).specialties('EG');
    expect(frOnly).toEqual([{ code: 'dentistry', ar: 'أسنان السوق', en: 'Dentistry (market)', fr: 'Médecine dentaire' }]);
    const both = await svc({ fr: true, es: true }, subset).specialties('EG');
    expect(both[0]).toMatchObject({ fr: 'Médecine dentaire', es: 'Odontología', en: 'Dentistry (market)' });
    const off = await svc({}, subset).specialties('EG');
    expect(Object.keys(off[0]!).sort()).toEqual(['ar', 'code', 'en']);
  });

  it('ON: care types add labelFr/labelEs; OFF keeps the exact old keys', async () => {
    const c = svc({ fr: true, es: true });
    const ct = await c.careTypes('EG');
    const doctors = ct.find((x) => x.code === 'DOCTORS')!;
    expect(doctors).toMatchObject({ labelEn: 'Doctors', labelAr: 'أطباء', labelFr: 'Médecins', labelEs: 'Médicos' });
    const physio = ct.find((x) => x.code === 'PHYSIOTHERAPY')!;
    expect(physio).toMatchObject({ labelFr: 'Kinésithérapie', labelEs: 'Fisioterapia' });
    const nursing = ct.find((x) => x.code === 'HOME_NURSING')!;
    expect(nursing).toMatchObject({ labelFr: 'Soins infirmiers à domicile', labelEs: 'Enfermería a domicilio' });
  });
});
