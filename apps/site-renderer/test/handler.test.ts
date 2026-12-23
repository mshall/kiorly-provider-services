// Ported from kiorly-marketplace apps/web/src/provider-site/__tests__ at 925dac24 (W98); only the import paths differ.
import { describe, expect, it, vi } from "vitest";
import { handleProviderSite, type HandlerConfig, type SiteRequest } from "../src/handler";
import { themeCss } from "../src/document";

const HOST = "dr-sample.test.kiorly.example";
const edge = { "x-kiorly-edge-host": HOST, "x-kiorly-edge-id": "edge-test", "x-kiorly-edge-ts": "1", "x-kiorly-edge-sig": "sig" };
const i = (ar: string, en: string) => ({ ar, en });
const HOSTILE = `</script><script>alert(1)</script>"><img src=x onerror=alert(1)>`;

const answer = (locale: "ar" | "en", slug = "") => ({
  kind: "RENDER",
  seo: {
    canonical: `https://${HOST}/${locale}${slug ? `/${slug}` : ""}`,
    alternates: [{ hreflang: "ar", href: `https://${HOST}/ar` }, { hreflang: "en", href: `https://${HOST}/en` }, { hreflang: "x-default", href: `https://${HOST}/ar` }],
    robotsMeta: "noindex,nofollow", locale, title: HOSTILE, description: HOSTILE,
    og: { url: `https://${HOST}/${locale}`, title: "t", description: "d", image: null, locale: "ar_EG", localeAlternates: ["en_US"], siteName: "s" },
    jsonLd: [{ "@type": "MedicalClinic", name: HOSTILE }],
  },
  content: {
    name: i("عيادة تجريبية", "Sample Clinic"),
    palette: { primary: "#1D4ED8", accent: "#0F766E", surface: "#FFFFFF", text: "#0F172A" },
    radius: "MD",
    pages: [
      { slug: "", titleI18n: i("الرئيسية", "Home"), sections: [
        { type: "HERO", titleI18n: i("أهلا بكم", HOSTILE) },
        { type: "SERVICES", titleI18n: i("الخدمات", "Services"), items: [i("كشف", "Check-up")] },
        { type: "TEXT", bodyI18n: { en: "English only" } },
        { type: "CTA", ctaLabelI18n: i("احجز", "Book") },
      ] },
      { slug: "about", titleI18n: i("من نحن", "About"), sections: [] },
    ],
    contact: { phone: "+201000000001", whatsapp: null, email: "javascript:alert(1)", mapUrl: "http://maps.example" },
  },
});

const upstream = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  vi.fn(async (_url: URL, _init: RequestInit) => new Response(JSON.stringify(body), { status, headers }));
const cfg = (f: ReturnType<typeof upstream>, over: Partial<HandlerConfig> = {}): HandlerConfig =>
  ({ enabled: true, apiOrigin: "http://provider.internal", fetch: f as unknown as typeof fetch, ...over });
const get = (url = "/ar", headers: SiteRequest["headers"] = edge): SiteRequest => ({ method: "GET", url, headers });

describe("provider direct-site renderer", () => {
  it("is closed while the switch is off: no upstream call, no content", async () => {
    const f = upstream(answer("ar"));
    const out = await handleProviderSite(get(), cfg(f, { enabled: false }));
    expect([out.status, f.mock.calls.length]).toEqual([404, 0]);
    expect(out.body).not.toContain("Sample Clinic");
  });

  it("forwards only the signed ingress headers; Host and X-Forwarded-Host are never used", async () => {
    const f = upstream(answer("ar"));
    await handleProviderSite(get("/ar?path=/en&utm_source=x", { ...edge, host: "evil.example", "x-forwarded-host": "evil.example", cookie: "c=1", authorization: "Bearer x" }), cfg(f));
    const [url, init] = f.mock.calls[0]!;
    expect(url.origin).toBe("http://provider.internal");
    expect(url.searchParams.getAll("path")).toEqual(["/ar"]);
    expect(Object.keys(init.headers as object).sort()).toEqual(["accept", ...Object.keys(edge)].sort());
    const unsigned = await handleProviderSite(get("/ar", { host: HOST }), cfg(f));
    expect([unsigned.status, f.mock.calls.length]).toEqual([421, 1]);
  });

  it.each([
    ["unknown host", { kind: "NOT_SERVED", status: 404, reason: "UNKNOWN_HOST" }, 404, 404],
    ["untrusted ingress", { kind: "NOT_SERVED", status: 421 }, 421, 421],
    ["unknown page", { kind: "NOT_FOUND", status: 404 }, 404, 404],
    ["private path", { kind: "PRIVATE", status: 200 }, 200, 404],
    ["switch off upstream", { code: "FEATURE_DISABLED" }, 403, 404],
    ["unexpected shape", { kind: "RENDER", seo: {}, content: {} }, 200, 503],
    ["upstream error", { error: "boom" }, 500, 503],
    ["unsafe redirect", { kind: "REDIRECT", status: 302, location: "javascript:alert(1)" }, 200, 503],
  ])("fails closed on %s", async (_name, body, upstreamStatus, status) => {
    const out = await handleProviderSite(get(), cfg(upstream(body, upstreamStatus)));
    expect(out.status).toBe(status);
    expect(out.headers["cache-control"]).toBe("no-store");
    expect(out.body).not.toContain("Sample Clinic");
  });

  it("answers 503 when the upstream cannot be reached", async () => {
    const out = await handleProviderSite(get(), cfg(vi.fn(async () => { throw new Error("down"); }) as never));
    expect(out.status).toBe(503);
  });

  it("performs the decided redirect", async () => {
    const out = await handleProviderSite(get("/"), cfg(upstream({ kind: "REDIRECT", status: 302, location: `https://${HOST}/ar` }, 200, { "cache-control": "no-store" })));
    expect(out).toMatchObject({ status: 302, headers: { location: `https://${HOST}/ar`, "cache-control": "no-store" }, body: "" });
  });

  it("renders Arabic right to left with canonical, hreflang and the edge cache headers", async () => {
    const out = await handleProviderSite(get("/ar"), cfg(upstream(answer("ar"), 200, { "cache-control": "public, max-age=0, s-maxage=300", "cache-tag": "site:s1", "x-internal": "no" })));
    expect(out.status).toBe(200);
    expect(out.body).toContain('<html lang="ar" dir="rtl">');
    expect(out.body).toContain(`<link rel="canonical" href="https://${HOST}/ar">`);
    expect(out.body).toContain(`hreflang="en" href="https://${HOST}/en"`);
    expect(out.body).toContain("الخدمات");
    expect(out.body).toContain('href="tel:+201000000001"');
    expect(out.body).not.toContain("English only"); // never the other language as a stand-in
    expect(out.headers).toMatchObject({ "cache-tag": "site:s1", "cache-control": "public, max-age=0, s-maxage=300" });
    expect(out.headers["x-internal"]).toBeUndefined();
    expect(out.headers["content-security-policy"]).toMatch(/^default-src 'none'; style-src 'sha256-/);
  });

  it("renders English left to right and escapes hostile content everywhere", async () => {
    const out = await handleProviderSite(get("/en"), cfg(upstream(answer("en"))));
    expect(out.body).toContain('<html lang="en" dir="ltr">');
    expect(out.body).not.toContain("<img");
    expect(out.body).not.toContain("<script>alert");
    // exactly the JSON-LD block, the journey wording (data) and the one journey script the CSP allows by hash
    expect([...out.body.matchAll(/<script([^>]*)>/g)].map((m) => m[1]!.trim())).toEqual(['type="application/ld+json"', 'type="application/json" id="ps-journey-config"', ""]);
    expect(out.body).not.toContain("javascript:alert");
    expect(out.body).not.toContain("http://maps.example");
  });

  it("answers 404 for a page the content does not hold, and HEAD carries no body", async () => {
    expect((await handleProviderSite(get("/ar/gone"), cfg(upstream(answer("ar", "gone"))))).status).toBe(404);
    const head = await handleProviderSite({ ...get("/ar/about"), method: "HEAD" }, cfg(upstream(answer("ar", "about"))));
    expect([head.status, head.body]).toEqual([200, ""]);
    expect((await handleProviderSite({ ...get(), method: "POST" }, cfg(upstream(answer("ar"))))).status).toBe(405);
  });

  it("writes only plain hex colours into CSS", () => {
    const css = themeCss({ primary: "red;}body{display:none", accent: "#0F766E", surface: "url(x)", text: "#000000" }, "constructor");
    expect(css).not.toMatch(/red|url|display|constructor/);
  });
});

describe("provider direct-site renderer in French and Spanish", () => {
  it.each([["fr", "Aller au contenu", "Téléphone"], ["es", "Saltar al contenido", "Teléfono"]])("renders %s left-to-right with its own labels and only its own content", async (locale, skip, phone) => {
    const base = answer("en");
    const t4 = (v: string) => ({ ar: "نص", en: `${v} en`, fr: `${v} fr`, es: `${v} es` });
    const body = {
      ...base,
      seo: { ...base.seo, canonical: `https://${HOST}/${locale}`, locale, alternates: ["ar", "en", "fr", "es"].map((l) => ({ hreflang: l, href: `https://${HOST}/${l}` })) },
      content: { ...base.content, name: t4("Name"), pages: [{ slug: "", titleI18n: t4("Home"), sections: [{ type: "HERO", titleI18n: t4("Hero") }, { type: "TEXT", bodyI18n: { en: "English only" } }] }] },
    };
    const out = await handleProviderSite(get(`/${locale}`), cfg(upstream(body)));
    expect(out.status).toBe(200);
    expect(out.body).toContain(`<html lang="${locale}" dir="ltr">`);
    for (const s of [skip, phone, `Hero ${locale}`, "Français", "Español"]) expect(out.body).toContain(s);
    for (const s of ["Hero en", "English only", "Skip to content"]) expect(out.body).not.toContain(s);
  });
});
