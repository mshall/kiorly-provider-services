// Ported from kiorly-marketplace apps/web/src/provider-site at 925dac24 (W98, gap G2 bootstrap). The Marketplace copy is removed in the follow-up PR (S3).
import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import tokensCss from "@kiorly/ui-components/tokens.css?inline";
import componentsCss from "@kiorly/ui-components/styles.css?inline";
import siteCss from "./site.css?inline";
import type { PageContent, PageSeo } from "./contract";
import { journeyClient } from "./journey/client";
import { JOURNEY_STRINGS } from "./journey/strings";
import { ProviderSitePage } from "./ProviderSitePage";
import { isUiLocale, type UiLocale } from "./strings";

export interface Document { html: string; csp: string }

const attr = (v: string): string => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** JSON inside a script element: nothing in it may end the element or start a comment. */
export const safeJson = (v: unknown): string =>
  JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const HEX = /^#[0-9a-fA-F]{6}$/;
const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const RADIUS = new Map([["NONE", "0"], ["SM", "4px"], ["MD", "8px"], ["LG", "16px"]]);
/** The provider's palette, as overrides of the shared tokens. Anything that is not a plain hex colour is ignored (nothing from content is ever written into CSS as text). */
export function themeCss(palette: PageContent["palette"], radius: string): string {
  const vars: string[] = [`--ps-radius:${RADIUS.get(radius) ?? "8px"}`, `--kui-button-radius:${RADIUS.get(radius) ?? "8px"}`];
  if (HEX.test(palette.primary)) {
    const on = lum(palette.primary) > 0.179 ? "#000000" : "#ffffff";
    vars.push(`--kx-primary:${palette.primary}`, `--kx-primary-hover:${palette.primary}`, `--kx-on-primary:${on}`, `--kx-focus:${palette.primary}`, `--ps-link:${palette.primary}`);
  }
  if (HEX.test(palette.accent)) vars.push(`--ps-accent:${palette.accent}`);
  if (HEX.test(palette.surface) && HEX.test(palette.text)) vars.push(`--ps-surface:${palette.surface}`, `--ps-text:${palette.text}`);
  return `:root{${vars.join(";")}}`;
}

const hashOf = (text: string): string => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const csp = (styles: string[], script?: string): string =>
  `default-src 'none'; style-src ${styles.map(hashOf).join(" ") || "'none'"}; ${script ? `script-src ${hashOf(script)}; connect-src 'self'; ` : ""}base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const page = (lang: string, dir: string, head: string, styles: string[], body: string, script?: string): Document => ({
  html: `<!doctype html><html lang="${attr(lang)}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}${styles.map((s) => `<style>${s}</style>`).join("")}</head><body>${body}${script ? `<script>${script}</script>` : ""}</body></html>`,
  csp: csp(styles, script),
});

/** The document of every refusal: no provider, no host, no reason. */
export const emptyDocument = (): Document => page("en", "ltr", `<meta name="robots" content="noindex,nofollow"><title>Page not found</title>`, [], `<main><h1>Page not found</h1><p lang="ar" dir="rtl">الصفحة غير موجودة</p></main>`);

/** The page of the answer's own canonical URL; null when the content does not hold that page. */
export function renderDocument(content: PageContent, seo: PageSeo): Document | null {
  if (!isUiLocale(seo.locale)) return null;
  const locale: UiLocale = seo.locale;
  let parts: string[];
  try { parts = new URL(seo.canonical).pathname.split("/").filter(Boolean); } catch { return null; }
  if (parts[0] !== locale || parts.length > 2) return null;
  const slug = parts[1] ?? "";
  if (!content.pages.some((p) => p.slug === slug)) return null;

  const meta = (key: "name" | "property", k: string, v: string) => `<meta ${key}="${k}" content="${attr(v)}">`;
  const head = [
    `<title>${attr(seo.title)}</title>`,
    meta("name", "description", seo.description),
    meta("name", "robots", seo.robotsMeta),
    `<link rel="canonical" href="${attr(seo.canonical)}">`,
    ...seo.alternates.filter((a) => a.hreflang === "x-default" || isUiLocale(a.hreflang)).map((a) => `<link rel="alternate" hreflang="${attr(a.hreflang)}" href="${attr(a.href)}">`),
    meta("property", "og:type", "website"),
    meta("property", "og:url", seo.og.url),
    meta("property", "og:title", seo.og.title),
    meta("property", "og:description", seo.og.description),
    meta("property", "og:site_name", seo.og.siteName),
    meta("property", "og:locale", seo.og.locale),
    ...seo.og.localeAlternates.map((l) => meta("property", "og:locale:alternate", l)),
    ...(seo.og.image ? [meta("property", "og:image", seo.og.image)] : []),
    ...seo.jsonLd.map((j) => `<script type="application/ld+json">${safeJson(j)}</script>`),
  ].join("");
  const body = renderToStaticMarkup(<ProviderSitePage content={content} seo={seo} locale={locale} slug={slug} />);
  // the journey: its wording as data, its behaviour as one inline script allowed by hash
  const contact = body.includes('id="contact"');
  const config = `<script type="application/json" id="ps-journey-config">${safeJson({ locale, t: JOURNEY_STRINGS[locale], contact })}</script>`;
  const script = `(${journeyClient.toString()})(window)`;
  return page(locale, locale === "ar" ? "rtl" : "ltr", head, [tokensCss, componentsCss, siteCss, themeCss(content.palette, content.radius)], body + config, script);
}
