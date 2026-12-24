/**
 * Applicant-facing and reviewer-facing wording for document reading (W346). One owner for the four notice keys the API returns
 * (`docIntel.notice.*`, from the engines package) so every screen says the same thing in every language.
 *
 * The wording is deliberate: reading is EXTRACTION. It never says a document is genuine, a person is who they claim to be, a
 * credential is valid, or a provider is approved. ar/en are the source; fr/es are MACHINE_DRAFT (not native-reviewed) like the rest
 * of the provider fr/es catalogue (provider-copy.ts) and are served only where that catalogue's locale gates allow.
 */
import { documentEngine as de } from '@kiorly/engines';

export type DocIntelLocale = 'en' | 'ar' | 'fr' | 'es';
export const DOC_INTEL_COPY_STATUS = { en: 'SOURCE', ar: 'SOURCE', fr: 'MACHINE_DRAFT', es: 'MACHINE_DRAFT' } as const;

type Keys = (typeof de.NOTICE_KEYS)[keyof typeof de.NOTICE_KEYS];
export const DOC_INTEL_COPY: Readonly<Record<Keys, Readonly<Record<DocIntelLocale, string>>>> = {
  [de.NOTICE_KEYS.extractionOnly]: {
    en: 'The text and fields below were read automatically from the page. This is not a check that the document is genuine, that the person is who they say they are, that the licence is valid, or that the provider is approved. A person must review it and decide.',
    ar: 'تمت قراءة النص والحقول التالية تلقائيًا من الصفحة. هذه ليست عملية تحقق من أصالة المستند أو من هوية الشخص أو من صلاحية الترخيص أو من اعتماد مقدّم الخدمة. يجب أن يراجعها شخص ويقرر.',
    fr: "Le texte et les champs ci-dessous ont été lus automatiquement sur la page. Ce n'est pas une vérification de l'authenticité du document, de l'identité de la personne, de la validité de la licence ni de l'agrément du prestataire. Une personne doit les examiner et décider.",
    es: 'El texto y los campos siguientes se leyeron automáticamente de la página. No es una comprobación de que el documento sea auténtico, de que la persona sea quien dice ser, de que la licencia sea válida ni de que el proveedor esté aprobado. Una persona debe revisarlo y decidir.',
  },
  [de.NOTICE_KEYS.fixture]: {
    en: 'TEST DATA ONLY. This page was not read; the values shown are placeholders from a development fixture and mean nothing about the document.',
    ar: 'بيانات اختبار فقط. لم تتم قراءة هذه الصفحة؛ القيم المعروضة عناصر نائبة من بيانات تطوير ولا تعني شيئًا عن المستند.',
    fr: "DONNÉES DE TEST UNIQUEMENT. Cette page n'a pas été lue ; les valeurs affichées sont des valeurs fictives d'un jeu de développement et ne disent rien du document.",
    es: 'SOLO DATOS DE PRUEBA. Esta página no se leyó; los valores mostrados son marcadores de un conjunto de desarrollo y no dicen nada del documento.',
  },
  [de.NOTICE_KEYS.unavailable]: {
    en: 'Automatic reading is not available right now. Nothing was read. Please review the document by hand.',
    ar: 'القراءة التلقائية غير متاحة حاليًا. لم تتم قراءة أي شيء. يرجى مراجعة المستند يدويًا.',
    fr: "La lecture automatique n'est pas disponible pour le moment. Rien n'a été lu. Veuillez examiner le document à la main.",
    es: 'La lectura automática no está disponible ahora. No se leyó nada. Revise el documento a mano.',
  },
  [de.NOTICE_KEYS.reviewRequired]: {
    en: 'A reviewer must confirm or correct each field before it is used. Corrections are kept next to the automatic reading.',
    ar: 'يجب أن يؤكد المراجع كل حقل أو يصححه قبل استخدامه. تُحفظ التصحيحات بجانب القراءة التلقائية.',
    fr: "Un évaluateur doit confirmer ou corriger chaque champ avant son utilisation. Les corrections sont conservées à côté de la lecture automatique.",
    es: 'Un revisor debe confirmar o corregir cada campo antes de usarlo. Las correcciones se conservan junto a la lectura automática.',
  },
};

/** Copy for a notice key; an unknown locale or key falls back to English, never to an empty string. */
export function docIntelCopy(key: string, locale: string): string {
  const row = (DOC_INTEL_COPY as Record<string, Record<string, string>>)[key];
  return row?.[locale] ?? row?.en ?? '';
}
