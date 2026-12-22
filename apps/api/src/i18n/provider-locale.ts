/**
 * Provider-side locale gate for fr/es copy (P3 row 2).
 *
 * The language gate is the platform's LAUNCH_LOCKED pair platform.i18n_fr / platform.i18n_es. This module only READS the flags through
 * the provider's existing FlagsService (signed snapshot + LKG consumer, the same one every provider flag uses). It never enables, seeds
 * or flips a flag. An unknown flag, a failed evaluation or an OFF gate fails closed to ar/en: the provider offers fr/es only when the
 * corresponding flag evaluates ON for the scope.
 *
 * The contract helpers do the rest: localeSupportFromFlags builds the selectable map; pickText refuses MACHINE_DRAFT for messaging and
 * for clinical/consent/financial/legal copy, so a machine draft is never sent or shown for a held domain.
 */
import {
  I18N_LANGUAGE_FLAGS,
  localeSupportFromFlags,
  negotiateLocale,
  pickText,
  type ContentDomain,
  type LocaleSupport,
  type ReviewStatus,
} from '@kiorly/contracts/i18n';

export type ProviderLocale = 'ar' | 'en' | 'fr' | 'es';
export const PROVIDER_LOCALES: readonly ProviderLocale[] = ['ar', 'en', 'fr', 'es'];
export const PROVIDER_LOCALE_FLAGS = I18N_LANGUAGE_FLAGS;
export const PROVIDER_LOCALE_FALLBACK: ProviderLocale = 'en';

export interface FlagReader {
  isEnabled(key: string, ctx?: { market?: string; orgId?: string }): Promise<boolean>;
}

export function isProviderLocale(v: unknown): v is ProviderLocale {
  return v === 'ar' || v === 'en' || v === 'fr' || v === 'es';
}

/** Pure support map from the two evaluated gate booleans. OFF (the default) leaves ar/en selectable and fr/es not selectable. */
export function providerLocaleSupport(frOn: boolean, esOn: boolean): LocaleSupport {
  return localeSupportFromFlags((key) => (key === PROVIDER_LOCALE_FLAGS.fr ? frOn === true : key === PROVIDER_LOCALE_FLAGS.es ? esOn === true : false));
}

/** Reads the launch-locked flags (fail closed) and derives the selectable locale support. */
export async function readProviderLocaleSupport(flags: FlagReader, ctx: { market?: string; orgId?: string } = {}): Promise<LocaleSupport> {
  const on: Record<string, boolean> = {};
  for (const key of [PROVIDER_LOCALE_FLAGS.fr, PROVIDER_LOCALE_FLAGS.es]) {
    try { on[key] = (await flags.isEnabled(key, ctx)) === true; } catch { on[key] = false; }
  }
  return providerLocaleSupport(on[PROVIDER_LOCALE_FLAGS.fr] === true, on[PROVIDER_LOCALE_FLAGS.es] === true);
}

/** Languages the provider may serve right now, registry order. With the gate OFF this is always ['ar', 'en']. */
export function selectableProviderLocales(support: LocaleSupport): ProviderLocale[] {
  return PROVIDER_LOCALES.filter((l) => support[l]?.selectable === true);
}

/**
 * The widget/embed language: an explicit `?locale=` wins only when that language is selectable; otherwise Accept-Language is negotiated
 * against the selectable set; otherwise the widget's long-standing English default applies. With the gate OFF fr/es never win.
 */
export function resolveWidgetLocale(input: { explicit?: unknown; acceptLanguage?: unknown }, support: LocaleSupport): ProviderLocale {
  if (isProviderLocale(input.explicit) && support[input.explicit]?.selectable === true) return input.explicit;
  const header = typeof input.acceptLanguage === 'string' ? input.acceptLanguage : Array.isArray(input.acceptLanguage) ? input.acceptLanguage.join(', ') : null;
  const extended = support['fr']?.selectable === true || support['es']?.selectable === true;
  if (!extended) {
    // The legacy rule, kept exactly while the launch-locked gate is OFF: Arabic only when the header starts with `ar`, else English.
    return /^\s*ar/i.test(header ?? '') ? 'ar' : PROVIDER_LOCALE_FALLBACK;
  }
  if (header) {
    const n = negotiateLocale(header, undefined, support);
    if (isProviderLocale(n.locale) && support[n.locale]?.selectable === true) return n.locale;
  }
  return PROVIDER_LOCALE_FALLBACK;
}

export interface ProviderTextSource { readonly en: string; readonly ar?: string }
export interface ProviderTextResult { readonly text: string; readonly servedLocale: ProviderLocale; readonly review: ReviewStatus; readonly degraded: boolean }

/**
 * Select provider copy for a locale. A fr/es draft is a MACHINE_DRAFT candidate and is used only when
 *  - the requested locale is selectable under the gate (support), AND
 *  - the contract's DomainPolicy allows MACHINE_DRAFT for the copy's domain (ui/error/marketing yes; messaging and
 *    clinical/consent/financial/legal no).
 * Anything else falls back to the approved English or Arabic source. Held copy has no candidate and therefore always falls back.
 */
export function pickProviderTextForLocale(input: {
  locale: ProviderLocale;
  support: LocaleSupport;
  source: ProviderTextSource;
  candidate?: string;
  domain: ContentDomain;
}): ProviderTextResult {
  const { locale, source, candidate, domain } = input;
  const entries: Record<string, { text: string; review: ReviewStatus } | undefined> = {
    en: { text: source.en, review: 'SOURCE_APPROVED' },
    ...(source.ar ? { ar: { text: source.ar, review: 'SOURCE_APPROVED' as ReviewStatus } } : {}),
  };
  if ((locale === 'fr' || locale === 'es') && typeof candidate === 'string' && candidate.length > 0 && input.support[locale]?.selectable === true) {
    entries[locale] = { text: candidate, review: 'MACHINE_DRAFT' };
  }
  const picked = pickText(entries, locale, domain);
  if (picked.found) return { text: picked.text, servedLocale: isProviderLocale(picked.tag) ? picked.tag : PROVIDER_LOCALE_FALLBACK, review: picked.review, degraded: picked.degraded };
  return { text: source.en, servedLocale: 'en', review: 'SOURCE_APPROVED', degraded: locale !== 'en' };
}

/** Convenience for callers that have only the English source and an optional fr/es draft. */
export function pickEnglishOrDraft(input: { locale: ProviderLocale; support: LocaleSupport; en: string; candidate?: string; domain: ContentDomain }): ProviderTextResult {
  return pickProviderTextForLocale({ locale: input.locale, support: input.support, source: { en: input.en }, candidate: input.candidate, domain: input.domain });
}
