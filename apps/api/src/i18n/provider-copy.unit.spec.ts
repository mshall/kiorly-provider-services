import { SPECIALTY_CODES, SPECIALTY_LABELS } from '@kiorly/platform/safety/safety-public';
import {
  careTypeDraft, embedDraft, flattenProviderDrafts, HELD_COPY, notificationDraft, nursingPresetDraft, professionBadgeDraft,
  PROVIDER_COPY, PROVIDER_COPY_REVIEW_DATE, PROVIDER_COPY_STATUS, providerDraft, providerSiteDraft, sandboxDraft, specialtyDraft,
} from './provider-copy';
import {
  pickEnglishOrDraft, pickProviderTextForLocale, PROVIDER_LOCALE_FLAGS, providerLocaleSupport, readProviderLocaleSupport, resolveWidgetLocale, selectableProviderLocales,
} from './provider-locale';
import { nursingPresetModel } from '../provider-site-nursing/nursing-preset';

const placeholders = (s: string): string[] => (s.match(/\{\{[a-zA-Z_]+\}\}|\{[a-zA-Z_]+\}/g) ?? []).slice().sort();

describe('provider fr/es catalogue — MACHINE_DRAFT completeness and holds', () => {
  it('labels every fr/es draft MACHINE_DRAFT and records the date', () => {
    expect(PROVIDER_COPY_STATUS).toEqual({ fr: 'MACHINE_DRAFT', es: 'MACHINE_DRAFT' });
    expect(PROVIDER_COPY_REVIEW_DATE).toBe('2026-12-22');
  });

  it('every drafted string has non-empty French and Spanish text, different from each other', () => {
    const all = flattenProviderDrafts();
    expect(Object.keys(all).length).toBeGreaterThan(100);
    for (const [k, v] of Object.entries(all)) {
      expect(v.fr.trim().length).toBeGreaterThan(0);
      expect(v.es.trim().length).toBeGreaterThan(0);
      expect(v.fr).not.toBe(v.es);
    }
  });

  it('covers all 36 specialty codes with official fr/es labels (never the English source)', () => {
    for (const code of SPECIALTY_CODES) {
      const fr = specialtyDraft(code, 'fr'); const es = specialtyDraft(code, 'es');
      expect(fr).toBeTruthy(); expect(es).toBeTruthy();
      expect(fr).not.toBe(SPECIALTY_LABELS[code].en);
      expect(es).not.toBe(SPECIALTY_LABELS[code].en);
    }
  });

  it('covers care types, dental, profession badges and the public catalogue explanations', () => {
    for (const code of ['DOCTORS', 'PHYSIOTHERAPY', 'HOME_NURSING', 'DENTAL']) { expect(careTypeDraft(code, 'fr')).toBeTruthy(); expect(careTypeDraft(code, 'es')).toBeTruthy(); }
    for (const code of ['PHYSICIAN', 'DENTIST', 'PHYSIOTHERAPIST', 'NURSE']) { expect(professionBadgeDraft(code, 'fr')).toBeTruthy(); expect(professionBadgeDraft(code, 'es')).toBeTruthy(); }
    expect(providerDraft(PROVIDER_COPY.catalogExplanations, 'outOfCoverage', 'fr')).toBeTruthy();
    expect(providerDraft(PROVIDER_COPY.catalogExplanations, 'outOfCoverage', 'es')).toBeTruthy();
  });

  it('covers every embed shell and sandbox demo string', () => {
    for (const k of ['denied', 'missing', 'off', 'embedded', 'nojs', 'title', 'unavailable', 'callbackClose']) { expect(embedDraft(k, 'fr')).toBeTruthy(); expect(embedDraft(k, 'es')).toBeTruthy(); }
    for (const k of ['h', 'p', 'live', 'snip', 'rolling', 'pinned', 'ifr', 'ao']) { expect(sandboxDraft(k, 'fr')).toBeTruthy(); expect(sandboxDraft(k, 'es')).toBeTruthy(); }
  });

  it('notification drafts are MACHINE_DRAFT and keep their placeholders in both languages', () => {
    for (const [group, section] of Object.entries(PROVIDER_COPY.notifications)) {
      for (const key of Object.keys(section)) {
        const fr = notificationDraft(group as keyof typeof PROVIDER_COPY.notifications, key, 'fr'); const es = notificationDraft(group as keyof typeof PROVIDER_COPY.notifications, key, 'es');
        expect(fr).toBeTruthy(); expect(es).toBeTruthy();
        expect(placeholders(fr!)).toEqual(placeholders(es!));
      }
    }
    expect(placeholders(notificationDraft('providerOpsMessages', 'DOCUMENTS_NEEDED_BODY', 'fr')!)).toEqual(['{ref}']);
    expect(placeholders(notificationDraft('providerSuccess', 'ABANDONED_ONBOARDING_BODY', 'es')!)).toEqual(['{org}']);
    expect(placeholders(notificationDraft('guidedOnboarding', 'DOC_HINT', 'fr')!)).toEqual(['{{creds}}', '{{docs}}']);
  });

  it('held clinical/consent/financial/legal copy has NO fr/es draft (stays en/ar)', () => {
    // held entries are declared
    expect(Object.keys(HELD_COPY.widget)).toEqual(expect.arrayContaining(['consent', 'consentDraft', 'reminders', 'analytics', 'deposit', 'depositNote']));
    expect(Object.keys(HELD_COPY.providerOpsMessages)).toEqual(expect.arrayContaining(['CREDENTIAL_RENEWAL', 'AGREEMENT_REMINDER', 'PAYMENT_SETUP_REMINDER', 'APPEAL_RECEIVED', 'APPEAL_DECIDED']));
    expect(Object.keys(HELD_COPY.providerSuccess)).toContain('SUBSCRIPTION_ISSUE');
    expect(Object.keys(HELD_COPY.catalog)).toContain('emergencyGuidance');
    // and absent from the draft sections
    for (const key of Object.keys(HELD_COPY.providerOpsMessages)) { expect(notificationDraft('providerOpsMessages', key, 'fr')).toBeUndefined(); expect(notificationDraft('providerOpsMessages', key, 'es')).toBeUndefined(); }
    for (const key of Object.keys(HELD_COPY.providerSuccess)) { expect(notificationDraft('providerSuccess', `${key}_BODY`, 'fr')).toBeUndefined(); expect(notificationDraft('providerSuccess', `${key}_SUBJECT`, 'fr')).toBeUndefined(); }
    expect(providerSiteDraft('pharmacyCancellationTerms', 'fr')).toBeUndefined();
    expect(nursingPresetDraft('__not_a_real_string__', 'fr')).toBeUndefined();
  });

  it('nursing preset carries fr/es drafts only when the site model enables those locales', () => {
    const base = { organizationId: 'org-1', displayNameI18n: { en: 'Sunrise Home Care', ar: 'سنرايز' } };
    const plain = nursingPresetModel(base);
    expect(plain.locales).toEqual(['ar', 'en']);
    const plainText = JSON.stringify(plain.pages);
    expect(plainText).not.toContain('"fr":'); expect(plainText).not.toContain('"es":');

    const wide = nursingPresetModel({ ...base, locales: ['ar', 'en', 'fr', 'es'] });
    expect(wide.locales).toEqual(['ar', 'en', 'fr', 'es']);
    const page = wide.pages.find((p) => p.pageId === 'pg-home')!;
    const hero = page.sections.find((s) => s.sectionId === 'sc-hero')!;
    expect((hero.bodyI18n as Record<string, string>).fr).toBe('Des infirmiers qualifiés à votre porte');
    expect((hero.bodyI18n as Record<string, string>).es).toBe('Enfermeros cualificados en su puerta');
    const draftFields = wide.pages.flatMap((p) => p.sections.flatMap((s) => [s.titleI18n, s.bodyI18n, s.ctaLabelI18n].filter((f) => !!f && f !== base.displayNameI18n)));
    expect(draftFields.length).toBeGreaterThan(9);
    for (const field of draftFields) { const f = field as Record<string, string>; expect(f.fr).toBeTruthy(); expect(f.es).toBeTruthy(); expect(f.fr).not.toBe(f.en); expect(f.es).not.toBe(f.en); }
    const faq = wide.pages.flatMap((p) => p.sections.flatMap((s) => s.faq ?? []));
    expect(faq.length).toBeGreaterThan(0);
    for (const f of faq) { expect((f.qI18n as Record<string, string>).fr).toBeTruthy(); expect((f.aI18n as Record<string, string>).es).toBeTruthy(); }
  });
});

describe('provider locale gate — launch-locked flags, fail closed', () => {
  const OFF = providerLocaleSupport(false, false);
  const ON = providerLocaleSupport(true, true);

  it('OFF = the default: only ar/en are selectable; fr/es are not', () => {
    expect(selectableProviderLocales(OFF)).toEqual(['ar', 'en']);
    expect(OFF['fr']?.selectable).toBe(false); expect(OFF['es']?.selectable).toBe(false);
    expect(selectableProviderLocales(providerLocaleSupport(true, false))).toEqual(['ar', 'en', 'fr']);
    expect(selectableProviderLocales(providerLocaleSupport(false, true))).toEqual(['ar', 'en', 'es']);
    expect(PROVIDER_LOCALE_FLAGS).toEqual({ fr: 'platform.i18n_fr', es: 'platform.i18n_es' });
  });

  it('widget locale resolution: flag OFF falls back to the existing ar/en behaviour', () => {
    expect(resolveWidgetLocale({ explicit: 'ar' }, OFF)).toBe('ar');
    expect(resolveWidgetLocale({ explicit: 'en' }, OFF)).toBe('en');
    expect(resolveWidgetLocale({ explicit: 'fr' }, OFF)).toBe('en');
    expect(resolveWidgetLocale({ explicit: 'es' }, OFF)).toBe('en');
    expect(resolveWidgetLocale({ acceptLanguage: 'fr-FR,fr;q=0.9' }, OFF)).toBe('en');
    expect(resolveWidgetLocale({ acceptLanguage: 'es-ES,es;q=0.9' }, OFF)).toBe('en');
    expect(resolveWidgetLocale({ acceptLanguage: 'ar-EG,ar;q=0.9' }, OFF)).toBe('ar');
    expect(resolveWidgetLocale({}, OFF)).toBe('en');
  });

  it('widget locale resolution: flag ON makes fr/es selectable (explicit first, then Accept-Language)', () => {
    expect(selectableProviderLocales(ON)).toEqual(['ar', 'en', 'fr', 'es']);
    expect(resolveWidgetLocale({ explicit: 'fr' }, ON)).toBe('fr');
    expect(resolveWidgetLocale({ explicit: 'es' }, ON)).toBe('es');
    expect(resolveWidgetLocale({ explicit: 'fr', acceptLanguage: 'es-ES' }, ON)).toBe('fr');
    expect(resolveWidgetLocale({ acceptLanguage: 'fr-FR,fr;q=0.9' }, ON)).toBe('fr');
    expect(resolveWidgetLocale({ acceptLanguage: 'es-ES,es;q=0.9' }, ON)).toBe('es');
    expect(resolveWidgetLocale({ explicit: 'fr' }, providerLocaleSupport(false, true))).toBe('en'); // es only: fr denied
  });

  it('reads the platform flags from the provider FlagsService, failing closed on error', async () => {
    const seen: string[] = [];
    const offFlags = { isEnabled: async (key: string) => { seen.push(key); return false; } };
    expect(selectableProviderLocales(await readProviderLocaleSupport(offFlags))).toEqual(['ar', 'en']);
    expect(seen).toEqual(['platform.i18n_fr', 'platform.i18n_es']);
    const broken = { isEnabled: async () => { throw new Error('control plane down'); } };
    expect(selectableProviderLocales(await readProviderLocaleSupport(broken))).toEqual(['ar', 'en']);
    const onFlags = { isEnabled: async () => true };
    expect(selectableProviderLocales(await readProviderLocaleSupport(onFlags))).toEqual(['ar', 'en', 'fr', 'es']);
  });

  it('pickProviderTextForLocale: flag OFF always returns the approved en/ar source', () => {
    const cand = 'Prendre rendez-vous';
    expect(pickEnglishOrDraft({ locale: 'fr', support: OFF, en: 'Book an appointment', candidate: cand, domain: 'ui' })).toMatchObject({ text: 'Book an appointment', servedLocale: 'en', degraded: true });
    // es-only gate: fr stays denied; es serves its own draft
    expect(pickEnglishOrDraft({ locale: 'fr', support: providerLocaleSupport(false, true), en: 'Book an appointment', candidate: cand, domain: 'ui' }).text).toBe('Book an appointment');
    expect(pickEnglishOrDraft({ locale: 'es', support: providerLocaleSupport(false, true), en: 'Book an appointment', candidate: 'Reservar una cita', domain: 'ui' }).text).toBe('Reservar una cita');
  });

  it('pickProviderTextForLocale: flag ON serves MACHINE_DRAFT for ui/marketing but never for messaging or held domains', () => {
    const ui = pickEnglishOrDraft({ locale: 'fr', support: ON, en: 'Book an appointment', candidate: 'Prendre rendez-vous', domain: 'ui' });
    expect(ui).toMatchObject({ text: 'Prendre rendez-vous', servedLocale: 'fr', review: 'MACHINE_DRAFT', degraded: false });
    expect(pickEnglishOrDraft({ locale: 'es', support: ON, en: 'Book an appointment', candidate: 'Reservar una cita', domain: 'marketing' })).toMatchObject({ text: 'Reservar una cita', servedLocale: 'es', review: 'MACHINE_DRAFT' });
    // messaging: a MACHINE_DRAFT is never sent, even with the language flag ON
    const msg = pickEnglishOrDraft({ locale: 'fr', support: ON, en: 'We received your request.', candidate: 'Nous avons reçu votre demande.', domain: 'messaging' });
    expect(msg).toMatchObject({ text: 'We received your request.', servedLocale: 'en', review: 'SOURCE_APPROVED', degraded: true });
    // held domains: no draft is ever eligible
    for (const domain of ['clinical', 'consent', 'financial', 'legal'] as const) {
      const r = pickEnglishOrDraft({ locale: 'fr', support: ON, en: 'Held source', candidate: 'Brouillon interdit', domain });
      expect(r).toMatchObject({ text: 'Held source', servedLocale: 'en', review: 'SOURCE_APPROVED', degraded: true });
    }
    // Arabic keeps its own approved source and is never affected by the gate
    expect(pickProviderTextForLocale({ locale: 'ar', support: ON, source: { en: 'Book', ar: 'احجز' }, candidate: 'Réserver', domain: 'ui' })).toMatchObject({ text: 'احجز', servedLocale: 'ar' });
  });
});
