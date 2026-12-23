// Ported from kiorly-marketplace apps/web/src/provider-site at 925dac24 (W98, gap G2 bootstrap). The Marketplace copy is removed in the follow-up PR (S3).
/** The renderer's own wording. Provider content comes from the published revision; only these labels are ours. */
export const UI_LOCALES = ["ar", "en", "fr", "es"] as const;
export type UiLocale = (typeof UI_LOCALES)[number];
export const isUiLocale = (v: string): v is UiLocale => (UI_LOCALES as readonly string[]).includes(v);

export const STRINGS: Record<UiLocale, Record<"skip" | "pages" | "language" | "languageName" | "contact" | "phone" | "whatsapp" | "email" | "map", string>> = {
  ar: { skip: "انتقل إلى المحتوى", pages: "صفحات الموقع", language: "اللغة", languageName: "العربية", contact: "تواصل معنا", phone: "الهاتف", whatsapp: "واتساب", email: "البريد الإلكتروني", map: "الموقع على الخريطة" },
  en: { skip: "Skip to content", pages: "Site pages", language: "Language", languageName: "English", contact: "Contact", phone: "Phone", whatsapp: "WhatsApp", email: "Email", map: "View on map" },
  // fr and es: machine-written, NOT reviewed by a native speaker. Serving them is still decided upstream (SITE_SERVED_LOCALES).
  fr: { skip: "Aller au contenu", pages: "Pages du site", language: "Langue", languageName: "Français", contact: "Contact", phone: "Téléphone", whatsapp: "WhatsApp", email: "E-mail", map: "Voir sur la carte" },
  es: { skip: "Saltar al contenido", pages: "Páginas del sitio", language: "Idioma", languageName: "Español", contact: "Contacto", phone: "Teléfono", whatsapp: "WhatsApp", email: "Correo electrónico", map: "Ver en el mapa" },
};
