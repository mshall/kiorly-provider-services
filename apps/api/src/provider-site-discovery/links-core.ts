import type { Locale, PublicProjection } from '../provider-sites/provider-sites-public';

/**
 * Durable share links of ONE published site on its canonical host: every address is a page that the composed site really has. Campaign tags are fixed,
 * non-identifying values from the booking attribution allowlist; they never change who is credited. QR images are drawn by the client from `qrPayload`.
 */
export const CAMPAIGNS = {
  qr: { utm_source: 'qr', utm_medium: 'print', qr: 'site' },
  social: { utm_source: 'social', utm_medium: 'social' },
  whatsapp: { utm_source: 'whatsapp', utm_medium: 'share' },
  print: { utm_source: 'print', utm_medium: 'print' },
} as const;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function buildLinks(host: string, p: PublicProjection) {
  return p.pages.flatMap((page) => p.locales.filter((l) => !!page.titleI18n[l]?.trim()).map((locale: Locale) => {
    const url = `https://${host}/${locale}${page.slug ? `/${page.slug}` : ''}`;
    const tagged = (c: keyof typeof CAMPAIGNS) => `${url}?${new URLSearchParams(CAMPAIGNS[c]).toString()}`;
    const title = page.titleI18n[locale]!.trim();
    return {
      page: page.slug || 'home', locale, title, url,
      qrPayload: tagged('qr'), social: tagged('social'), print: tagged('print'),
      whatsappShare: `https://wa.me/?text=${encodeURIComponent(tagged('whatsapp'))}`,
      websiteButton: `<a href="${escapeHtml(url)}">${escapeHtml(title)}</a>`,
    };
  }));
}
