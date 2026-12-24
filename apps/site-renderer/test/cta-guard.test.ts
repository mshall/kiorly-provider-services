// @vitest-environment jsdom
/**
 * V6-B11 guard (V6-K matrix A12): a public provider page never shows a placeholder or dead primary action. It runs the server document AND the page's own inline script
 * in every journey state, then looks at what a visitor can see and click. A failure here is fixed in the page, never by taking a state or a product out of the lists.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderDocument } from "../src/document";
import type { PageContent, PageSeo } from "../src/contract";
import { isPlaceholderLabel } from "../src/placeholder";
import { UI_LOCALES, type UiLocale } from "../src/strings";
import { JOURNEY_STRINGS } from "../src/journey/strings";
import fixture from "./fixtures/render-answer.json";

const BASE = "/api/v1/public/provider-sites/journey";
const PRODUCTS = ["clinic", "pharmacy", "lab", "dental", "radiology", "nursing"] as const;

/** Every way the page can offer something that does nothing. Returns one line per problem. */
export function ctaProblems(root: Document): string[] {
  const out: string[] = [];
  const shown = (e: Element) => !e.closest("[hidden]") && !e.closest("noscript");
  for (const el of Array.from(root.body.querySelectorAll<HTMLElement>("a, button, [role=button]")).filter(shown)) {
    const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
    if (isPlaceholderLabel(name)) out.push(`placeholder label "${name}"`);
    if (el.tagName !== "A") continue;
    const href = el.getAttribute("href")?.trim() ?? "";
    if (!href || href === "#" || /^(javascript|data):/i.test(href)) { out.push(`"${name}" goes nowhere (href="${href}")`); continue; }
    if (/^https?:\/\/([^/]*\.)?example\.(com|org|net)([/:]|$)/i.test(href)) out.push(`"${name}" points at a placeholder address`);
    if (href.startsWith("#")) {
      const target = root.getElementById(href.slice(1));
      if (!target) out.push(`"${name}" points at ${href}, which is not on the page`);
      else if (!shown(target)) out.push(`"${name}" points at ${href}, which is hidden`);
    }
  }
  return out;
}

const t4 = (v: string) => ({ ar: `${v} ar`, en: v, fr: `${v} fr`, es: `${v} es` });
const all = (v: string) => ({ ar: v, en: v, fr: v, es: v });
const page = (contact: boolean, label = t4("Book now")): PageContent => ({
  name: t4("Sample"),
  palette: { primary: "#1D4ED8", accent: "#0F766E", surface: "#FFFFFF", text: "#0F172A" },
  radius: "MD",
  pages: [{ slug: "", titleI18n: t4("Home"), sections: [{ type: "CTA", ctaLabelI18n: label }] }],
  contact: { phone: contact ? "+201000000001" : null, whatsapp: null, email: null, mapUrl: null },
});
const seo = (locale: UiLocale): PageSeo => ({
  canonical: `https://s.sites.test/${locale}`, alternates: [], robotsMeta: "noindex", locale, title: "t", description: "d",
  og: { url: "https://s.sites.test", title: "t", description: "d", image: null, locale: "en_US", localeAlternates: [], siteName: "s" }, jsonLd: [],
});

/** Loads the server document into jsdom; returns the exact inline script the page carries (not yet run). */
function load(content: PageContent, locale: UiLocale): string {
  const parsed = new DOMParser().parseFromString(renderDocument(content, seo(locale))!.html, "text/html");
  const scripts = Array.from(parsed.querySelectorAll("script:not([type])"));
  const script = scripts.map((s) => s.textContent).join("");
  scripts.forEach((s) => s.remove());
  document.documentElement.innerHTML = parsed.documentElement.innerHTML;
  return script;
}

let calls: string[] = [];
type Capabilities = { status: number; body: unknown } | "offline";
function api(capabilities: Capabilities) {
  calls = [];
  vi.stubGlobal("fetch", window.fetch = vi.fn(async (url: string) => {
    const path = url.slice(BASE.length);
    calls.push(path);
    if (path !== "") return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
    if (capabilities === "offline") throw new TypeError("offline");
    return new Response(JSON.stringify(capabilities.body), { status: capabilities.status });
  }) as typeof fetch);
}
const STATES: Array<[string, (product: string) => Capabilities]> = [
  ["open", (p) => ({ status: 200, body: { products: [{ product: p, open: true }] } })],
  ["product closed", (p) => ({ status: 200, body: { products: [{ product: p, open: false }] } })],
  ["no product", () => ({ status: 200, body: { products: [] } })],
  ["product this page does not know", () => ({ status: 200, body: { products: [{ product: "spa", open: true }] } })],
  ["switched off", () => ({ status: 403, body: { code: "FEATURE_DISABLED" } })],
  ["not a serving site", () => ({ status: 404, body: { code: "SITE_NOT_AVAILABLE" } })],
  ["server error", () => ({ status: 503, body: { code: "TEMPORARILY_UNAVAILABLE" } })],
  ["offline", () => "offline"],
];
/** The script's one start-up call has been answered and drawn. */
const settle = () => new Promise((r) => setTimeout(r, 0));
const primaries = () => Array.from(document.querySelectorAll<HTMLAnchorElement>("a[data-ps-cta]"));
const visible = (e: Element) => !e.closest("[hidden]");

beforeEach(() => { sessionStorage.clear(); });

describe("the guard itself fails on a dead or placeholder action", () => {
  it.each([
    ['<a href="#">Book</a>', /goes nowhere/],
    ["<a>Book</a>", /goes nowhere/],
    ['<a href="javascript:void(0)">Book</a>', /goes nowhere/],
    ['<a href="#missing">Book</a>', /not on the page/],
    ['<a href="#j">Book</a><section id="j" hidden></section>', /is hidden/],
    ['<a href="https://example.com/book">Book</a>', /placeholder address/],
    ["<button>TODO</button>", /placeholder label/],
    ['<a href="/en">Lorem ipsum</a>', /placeholder label/],
    ["<button>{{cta}}</button>", /placeholder label/],
    ["<button></button>", /placeholder label/],
  ])("%s", (html, expected) => {
    document.body.innerHTML = html;
    expect(ctaProblems(document).join("\n")).toMatch(expected);
  });

  it("does not catch real wording in any language", () => {
    for (const s of ["Book now", "احجز الآن", "Commencer", "Empezar", "Todo incluido", "Request a visit", "Book a test", "Label printing"]) expect(isPlaceholderLabel(s), s).toBe(false);
    for (const locale of UI_LOCALES) for (const p of PRODUCTS) expect(isPlaceholderLabel(JOURNEY_STRINGS[locale][`cta_${p}`]), `${locale} ${p}`).toBe(false);
  });
});

describe.each(UI_LOCALES)("public page, %s", (locale) => {
  describe.each([true, false])("contact details: %s", (contact) => {
    it("shows no dead action before the script runs (and without JavaScript)", () => {
      load(page(contact), locale);
      expect(ctaProblems(document)).toEqual([]);
    });

    it.each(PRODUCTS.flatMap((p) => STATES.map(([state, answer]) => [p, state, answer] as const)))("%s, %s", async (product, state, answer) => {
      api(answer(product));
      new Function("window", load(page(contact), locale))(window);
      await settle();
      await settle();
      expect(ctaProblems(document)).toEqual([]);
      const offered = primaries().filter(visible);
      if (state === "open") {
        expect(offered.map((a) => a.getAttribute("href"))).toEqual(["#ps-journey"]);
        const button = document.querySelector<HTMLButtonElement>("#ps-journey button.ps-cta")!;
        expect(button.textContent).toBe(JOURNEY_STRINGS[locale][`cta_${product}`]);
        button.click();
        await vi.waitFor(() => expect(calls).toContain(`/${product}/catalog`));
      } else {
        // the provider's "book" wording is not promised while nothing can be booked: a contact link, or nothing
        for (const a of offered) expect(a.getAttribute("href")).toBe("#contact");
        expect(document.querySelector("#ps-journey button.ps-cta")).toBeNull();
      }
    });
  });

  it.each(["TODO", "Lorem ipsum", "{{cta}}", "...", "[Button text]"])("a stand-in label %s is never offered, open journey or not", async (label) => {
    api(STATES[0]![1]("clinic"));
    new Function("window", load(page(true, all(label)), locale))(window);
    await settle();
    await settle();
    expect(primaries()).toEqual([]);
    expect(document.body.textContent).not.toContain(label);
    expect(ctaProblems(document)).toEqual([]);
  });
});

it("the page's stylesheet keeps `hidden` actions hidden (the button styles would draw them otherwise)", () => {
  // the test run does not process CSS and jsdom lays nothing out, so the rule is read from the sheet the document inlines
  expect(readFileSync(resolve(__dirname, "../src/site.css"), "utf8")).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  expect(readFileSync(resolve(__dirname, "../src/document.tsx"), "utf8")).toMatch(/import siteCss from "\.\/site\.css\?inline"/);
});

it("the committed render fixture has no dead or placeholder action", () => {
  const answer = fixture as unknown as { content: PageContent; seo: PageSeo };
  const doc = new DOMParser().parseFromString(renderDocument(answer.content, answer.seo)!.html, "text/html");
  expect(ctaProblems(doc)).toEqual([]);
});
