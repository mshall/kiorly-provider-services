// @vitest-environment jsdom
// V6-B18 (acceptance A08, local part): automated accessibility structure of the public provider page in the four locales, synthetic content only.
// jsdom has no layout or painting: contrast, reflow and focus rings are NOT proven here, and nothing here is a screen-reader test.
import { readFileSync } from "node:fs";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import type { PageContent, PageSeo } from "../src/contract";
import { emptyDocument, renderDocument } from "../src/document";
import { UI_LOCALES, type UiLocale } from "../src/strings";

const t4 = (v: string) => ({ ar: `${v} ar`, en: v, fr: `${v} fr`, es: `${v} es` });
const content: PageContent = {
  name: t4("Demo Clinic"),
  palette: { primary: "#1D4ED8", accent: "#0F766E", surface: "#FFFFFF", text: "#0F172A" },
  radius: "MD",
  pages: [
    { slug: "", titleI18n: t4("Home"), sections: [
      { type: "HERO", titleI18n: t4("Welcome") },
      { type: "SERVICES", titleI18n: t4("Services"), items: [t4("Check-up")] },
      { type: "FAQ", titleI18n: t4("Questions"), faq: [{ qI18n: t4("Hours?"), aI18n: t4("Daily.") }] },
      { type: "CTA", ctaLabelI18n: t4("Book a visit") },
    ] },
    { slug: "about", titleI18n: t4("About"), sections: [] },
  ],
  contact: { phone: "+201000000001", whatsapp: "+201000000002", email: "hello@demo.example", mapUrl: "https://maps.example/demo" },
};
const seo = (locale: UiLocale): PageSeo => ({
  canonical: `https://demo.example/${locale}`, alternates: UI_LOCALES.map((l) => ({ hreflang: l, href: `https://demo.example/${l}` })), robotsMeta: "noindex", locale,
  title: "Demo Clinic", description: "synthetic", og: { url: "https://demo.example", title: "t", description: "d", image: null, locale: "en_US", localeAlternates: [], siteName: "s" }, jsonLd: [],
});
function load(html: string): void {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  for (const a of ["lang", "dir"]) document.documentElement.setAttribute(a, parsed.documentElement.getAttribute(a) ?? "");
  document.head.innerHTML = parsed.head.innerHTML.replace(/<style>[\s\S]*?<\/style>/g, "");
  document.body.innerHTML = parsed.body.innerHTML.replace(/<script[\s\S]*?<\/script>/g, "");
}
const violations = async () =>
  (await axe.run(document, { rules: { "color-contrast": { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);

const siteCss = readFileSync("src/site.css", "utf8"); // vitest stubs CSS imports, so the sheet is read as a file

describe.each(UI_LOCALES)("provider page accessibility structure (%s)", (locale) => {
  it("declares language and direction, one of each landmark, named navigations and a single first h1", async () => {
    load(renderDocument(content, seo(locale))!.html);
    expect([document.documentElement.lang, document.documentElement.dir]).toEqual([locale, locale === "ar" ? "rtl" : "ltr"]);
    expect(["body > header", "body > main", "body > footer"].map((s) => document.querySelectorAll(s).length)).toEqual([1, 1, 1]);
    const navs = [...document.querySelectorAll("nav")].map((n) => n.getAttribute("aria-label"));
    expect(new Set(navs).size).toBe(2);
    expect(navs.every(Boolean)).toBe(true);
    const levels = [...document.querySelectorAll("h1,h2,h3")].map((h) => Number(h.tagName[1]));
    expect([levels[0], levels.filter((l) => l === 1).length]).toEqual([1, 1]);
    expect(await violations()).toEqual([]);
  });

  it("is operable with native controls only: skip link first, its target exists, no positive tabindex", () => {
    load(renderDocument(content, seo(locale))!.html);
    const first = document.querySelector("a[href],button,summary,input,select,[tabindex]")!;
    expect(first.getAttribute("href")).toBe("#main");
    expect(document.getElementById("main")).not.toBeNull();
    expect(document.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toBeNull();
    expect(document.querySelector("[onclick]")).toBeNull();
  });
});

describe("refusal page and reflow", () => {
  it("has no automated violations on the refusal page", async () => {
    load(emptyDocument().html);
    expect(await violations()).toEqual([]);
  });

  // Measured in a real browser at 320 CSS px (400% zoom): a long e-mail address or a long one-word name widened the page to 406..1011 px.
  it("lets provider text wrap in the header, content and contact list (WCAG 1.4.10)", () => {
    expect(siteCss).toMatch(/\.ps-header, main, \.ps-contact \{[^}]*overflow-wrap: anywhere;/);
  });
});
