// @vitest-environment jsdom
// Ported from kiorly-marketplace journey.test.ts (PR #499); the address-chain expectation differs: only one address goes upstream.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleProviderSite, type HandlerConfig, type SiteRequest } from "../src/handler";
import { renderDocument } from "../src/document";
import type { PageContent, PageSeo } from "../src/contract";
import { UI_LOCALES, type UiLocale } from "../src/strings";
import { JOURNEY_KEYS, JOURNEY_STRINGS } from "../src/journey/strings";

const BASE = "/api/v1/public/provider-sites/journey";
const PRODUCTS = ["clinic", "pharmacy", "lab", "dental", "radiology", "nursing"] as const;
type Product = (typeof PRODUCTS)[number];
const soon = () => new Date(Date.now() + 2 * 86_400_000).toISOString();
const t4 = (v: string) => ({ ar: `${v} ar`, en: v, fr: `${v} fr`, es: `${v} es` });

const content = (contact: boolean): PageContent => ({
  name: t4("Clinic"),
  palette: { primary: "#1D4ED8", accent: "#0F766E", surface: "#FFFFFF", text: "#0F172A" },
  radius: "MD",
  pages: [{ slug: "", titleI18n: t4("Home"), sections: [{ type: "CTA", ctaLabelI18n: t4("Book now") }] }],
  contact: { phone: contact ? "+201000000001" : null, whatsapp: null, email: null, mapUrl: null },
});
const seo = (locale: UiLocale): PageSeo => ({
  canonical: `https://s.example/${locale}`, alternates: [], robotsMeta: "noindex", locale, title: "t", description: "d",
  og: { url: "https://s.example", title: "t", description: "d", image: null, locale: "en_US", localeAlternates: [], siteName: "s" }, jsonLd: [],
});

/** The server's document, loaded into jsdom; the script that runs is the exact text the page carries. */
function load(locale: UiLocale = "en", contact = true): string {
  const html = renderDocument(content(contact), seo(locale))!.html;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const script = [...parsed.querySelectorAll("script:not([type])")].map((s) => s.textContent).join("");
  parsed.querySelectorAll("script:not([type])").forEach((s) => s.remove());
  document.documentElement.innerHTML = parsed.documentElement.innerHTML;
  return script;
}
const run = (script: string) => new Function("window", script)(window);

const ITEMS: Record<Product, Record<string, unknown>> = {
  clinic: { kind: "PRACTITIONER", name: t4("Dr Sample"), services: [{ ref: "svc1", name: t4("Visit"), priceMinor: 30000, currency: "EGP", durationMinutes: 20 }] },
  pharmacy: { ref: "itm1", name: t4("Vitamin"), priceMinor: 5000, currency: "EGP", purchasable: true },
  lab: { ref: "tst1", name: t4("Panel"), priceMinor: 9000, currency: "EGP" },
  dental: { ref: "den1", name: t4("Check"), serviceKind: "CONSULTATION", bookableOnline: true, priceMinor: 100, currency: "EGP" },
  radiology: { examRef: "ex1", name: t4("Xray"), price: { amountMinor: 100, currency: "EGP" }, branchIds: ["b1"], referralRequired: true, equipment: { available: true } },
  nursing: { ref: "nrs1", name: t4("Visit"), price: { perVisitMinor: 100, currency: "EGP" }, durationMinutes: 60 },
};

interface Sent { method: string; path: string; headers: Record<string, string>; body: Record<string, unknown> | undefined }
type Answer = { status?: number; body: unknown } | "offline";
let sent: Sent[] = [];
/** A fake of the journey API; `over` replaces the answer of one route. */
function api(product: Product, over: Record<string, Answer | Answer[]> = {}) {
  const defaults: Record<string, unknown> = {
    "": { products: [{ product, open: true }] },
    "/session": { guestSession: "gs-1", expiresAt: soon() },
    [`/${product}/catalog`]: { items: [ITEMS[product]], nextCursor: null, coverage: { districts: ["maadi"] }, careNeeds: ["WOUND_CARE"] },
    [`/${product}/availability`]: { options: [{ resourceRef: "slot1", slotRef: "slot1", startsAt: soon(), arrivalWindowEndsAt: soon(), method: "PICKUP" }], emptyReason: "NONE" },
    [`/${product}/quote`]: { quoteId: "q1", total: { amountMinor: 30000, currency: "EGP" }, mandatoryFees: [], durationMinutes: 20, validUntil: soon(), estimate: false, cancellationTerms: null },
    [`/${product}/requests`]: { requestId: "req_0001", correlationId: "c", state: "RECEIVED", expectedResponse: null, paymentRequired: true, reservationExpiresAt: soon() },
    [`/${product}/requests/req_0001`]: { requestId: "req_0001", request: "RECEIVED", payment: "PENDING", fulfillment: "NOT_STARTED", release: "NOT_RELEASED", updatedAt: soon() },
    [`/${product}/requests/req_0001/cancel`]: { requestId: "req_0001", request: "CANCELLED", payment: "PENDING", fulfillment: "NOT_STARTED", release: "NOT_RELEASED", updatedAt: soon() },
  };
  vi.stubGlobal("fetch", window.fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(BASE.length);
    sent.push({ method: init.method!, path, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined });
    const o = over[path];
    const a: Answer = (Array.isArray(o) ? (o.length > 1 ? o.shift()! : o[0]!) : o) ?? { body: defaults[path] };
    if (a === "offline") throw new TypeError("offline");
    return new Response(JSON.stringify(a.body ?? { code: "NOT_FOUND" }), { status: a.status ?? (a.body === undefined ? 404 : 200) });
  }) as typeof fetch);
}

const journey = () => document.getElementById("ps-journey")!;
const buttons = () => [...journey().querySelectorAll("button")];
const byText = (text: string) => buttons().find((b) => b.textContent!.includes(text));
const until = <T>(f: () => T) => vi.waitFor(() => { const v = f(); expect(v).toBeTruthy(); return v as NonNullable<T>; });
const click = async (text: string) => (await until(() => byText(text))).click();
const fill = (name = "Test Person", phone = "+20 100 000 0009", consent = true) => {
  (document.getElementById("ps-name") as HTMLInputElement).value = name;
  (document.getElementById("ps-phone") as HTMLInputElement).value = phone;
  (document.getElementById("ps-consent") as HTMLInputElement).checked = consent;
};
const submit = () => journey().querySelector("form.ps-form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

async function toDetails(product: Product, locale: UiLocale = "en") {
  const t = JOURNEY_STRINGS[locale];
  run(load(locale));
  await click(t[`cta_${product}`]);
  await click(product === "clinic" ? "Visit" : String((ITEMS[product].name as { en: string; ar: string; fr: string; es: string })[locale]));
  if (product === "nursing" || product === "pharmacy") await click(t.continue);
  if (product !== "pharmacy") (await until(() => journey().querySelector<HTMLButtonElement>(".ps-times button"))).click();
  await until(() => document.getElementById("ps-name"));
}

beforeEach(() => { sent = []; sessionStorage.clear(); localStorage.clear(); });

describe("primary action per product", () => {
  it.each(PRODUCTS)("%s: completes catalog, time, quote, request, status and cancel with only real calls", async (product) => {
    api(product);
    await toDetails(product);
    fill();
    submit();
    await until(() => journey().textContent!.includes("req_0001"));
    expect(journey().textContent).toContain(JOURNEY_STRINGS.en.payNotTaken);
    expect(journey().textContent).not.toContain(JOURNEY_STRINGS.en.s_CONFIRMED);
    const request = sent.find((s) => s.path === `/${product}/requests`)!;
    expect(request.headers["idempotency-key"]).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(request.headers["x-kiorly-guest-session"]).toBe("gs-1");
    const allowed = ["locale", "quoteId", "consent", "contact", ...(product === "radiology" ? ["slotRef", "startsAt"] : []), ...(product === "nursing" ? ["careNeed", "preferredFrom", "preferredTo"] : [])];
    expect(Object.keys(request.body!).sort()).toEqual(allowed.sort());
    await click(JOURNEY_STRINGS.en.status);
    await click(JOURNEY_STRINGS.en.cancel);
    await click(JOURNEY_STRINGS.en.confirmCancel);
    await until(() => journey().textContent!.includes(JOURNEY_STRINGS.en.s_CANCELLED));
    expect(byText(JOURNEY_STRINGS.en.cancel)).toBeUndefined();
    // no name or phone anywhere but the one request body
    const stored = JSON.stringify([{ ...sessionStorage }, { ...localStorage }, document.cookie, location.href, sent.map((s) => [s.path, s.headers])]);
    expect(stored).not.toMatch(/Test Person|100 000/);
    expect(localStorage.length).toBe(0);
  });

  it.each(UI_LOCALES)("speaks %s from the first button to the form", async (locale) => {
    api("lab");
    await toDetails("lab", locale);
    expect(journey().textContent).toContain(JOURNEY_STRINGS[locale].consent);
    expect(sent.filter((s) => s.body?.locale).every((s) => s.body!.locale === locale)).toBe(true);
    expect(Object.keys(JOURNEY_STRINGS[locale]).sort()).toEqual([...JOURNEY_KEYS].sort());
    expect(Object.values(JOURNEY_STRINGS[locale]).every((v) => v.trim())).toBe(true);
  });
});

describe("no placeholder call to action", () => {
  const dead = () => [...document.querySelectorAll("a")].filter((a) => !a.hidden).filter((a) => {
    const href = a.getAttribute("href") ?? "";
    return !href || href === "#" || (href.startsWith("#") && !document.getElementById(href.slice(1))) || (href === "#contact" && a.textContent!.includes("Book now"));
  });

  it.each(UI_LOCALES.flatMap((l) => [[l, true], [l, false]] as const))("server page without script (%s, contact %s) promises no booking", (locale, contact) => {
    load(locale, contact);
    expect(dead()).toEqual([]);
    expect(journey().hasAttribute("hidden")).toBe(true);
    expect([...document.querySelectorAll("a:not([hidden])")].some((a) => a.textContent === `Book now${locale === "en" ? "" : ` ${locale}`}`)).toBe(false);
  });

  it.each([["switch off", 403, "FEATURE_DISABLED"], ["unknown site", 404, "SITE_NOT_AVAILABLE"]])("offers nothing when the journey answers %s", async (_n, status, code) => {
    api("clinic", { "": { status, body: { code } } });
    run(load());
    await until(() => sent.length);
    await new Promise((r) => setTimeout(r, 0));
    expect([journey().hasAttribute("hidden"), buttons().length, document.querySelector("a[data-ps-cta]")!.textContent]).toEqual([true, 0, "Contact"]);
  });

  it("shows a closed product as closed, with no button, and keeps the contact link", async () => {
    api("dental", { "": { body: { products: [{ product: "dental", open: false }] } } });
    run(load());
    await until(() => journey().textContent!.includes(JOURNEY_STRINGS.en.closedProduct));
    expect(buttons()).toEqual([]);
    expect(document.querySelector("a[data-ps-cta]")!.getAttribute("href")).toBe("#contact");
    expect(dead()).toEqual([]);
  });

  it("gives the provider's wording to the page button only once a journey is open", async () => {
    api("clinic");
    run(load());
    await until(() => document.querySelector("a[data-ps-cta]")!.textContent === "Book now");
    expect(document.querySelector("a[data-ps-cta]")!.getAttribute("href")).toBe("#ps-journey");
    expect(dead()).toEqual([]);
  });
});

describe("states and recovery", () => {
  it.each([
    ["NO_AVAILABILITY", "noAvailability"], ["BRANCH_CLOSED", "branchClosed"], ["SERVICE_PAUSED", "servicePaused"],
  ] as const)("says %s and offers no time", async (emptyReason, key) => {
    api("clinic", { "/clinic/availability": { body: { options: [], emptyReason } } });
    run(load());
    await click(JOURNEY_STRINGS.en.cta_clinic);
    await click("Visit");
    await until(() => journey().textContent!.includes(JOURNEY_STRINGS.en[key]));
    expect(journey().querySelector(".ps-times")).toBeNull();
  });

  it.each([
    [503, { code: "CENTRE_UNREACHABLE", closed: true }, "e_closed", false],
    [503, { code: "TEMPORARILY_UNAVAILABLE", closed: true }, "e_temporary", true],
    [429, { code: "GROWTH_RATE_LIMITED", retryAfterSec: 30 }, "e_rate", true],
  ] as const)("catalog answering %s %o shows %s", async (status, body, key, retry) => {
    api("lab", { "/lab/catalog": { status, body } });
    run(load());
    await click(JOURNEY_STRINGS.en.cta_lab);
    await until(() => journey().querySelector('[role="alert"]')?.textContent?.includes(JOURNEY_STRINGS.en[key]));
    expect(!!byText(JOURNEY_STRINGS.en.retry)).toBe(retry);
  });

  it("closes a laboratory whose booking is not active", async () => {
    api("lab", { "/lab/catalog": { body: { items: [ITEMS.lab], booking: { active: false, reason: "X" } } } });
    run(load());
    await click(JOURNEY_STRINGS.en.cta_lab);
    await until(() => journey().querySelector(".ps-panel")!.textContent!.includes(JOURNEY_STRINGS.en.closedProduct));
    expect(byText("Panel")).toBeUndefined();
  });

  it("validates before sending, and a double submit sends one request", async () => {
    api("clinic");
    await toDetails("clinic");
    fill("x", "abc", false);
    submit();
    expect(document.getElementById("ps-name")!.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement!.id).toBe("ps-name");
    fill();
    submit();
    submit();
    await until(() => journey().textContent!.includes("req_0001"));
    expect(sent.filter((s) => s.path === "/clinic/requests")).toHaveLength(1);
  });

  it("retries a lost answer with the same key, and after a refresh says it is unsure", async () => {
    api("clinic", { "/clinic/requests": "offline" });
    await toDetails("clinic");
    fill();
    submit();
    await until(() => journey().querySelector('form [role="alert"]'));
    submit();
    await until(() => sent.filter((s) => s.path === "/clinic/requests").length === 2);
    const keys = sent.filter((s) => s.path === "/clinic/requests").map((s) => s.headers["idempotency-key"]);
    expect(keys[0]).toBe(keys[1]);
    await until(() => journey().querySelector('form [role="alert"]'));
    run(load()); // refresh
    await until(() => journey().textContent!.includes(JOURNEY_STRINGS.en.unsure));
  });

  it("keeps the session and the request number across a refresh", async () => {
    api("clinic");
    await toDetails("clinic");
    fill();
    submit();
    await until(() => journey().textContent!.includes("req_0001"));
    sent = [];
    run(load("ar"));
    await click("req_0001");
    await until(() => journey().textContent!.includes(JOURNEY_STRINGS.ar.s_RECEIVED));
    expect(sent.some((s) => s.path === "/session")).toBe(false);
  });

  it("tells an expired session apart on status: the request cannot be opened", async () => {
    api("clinic", { "/clinic/requests/req_0001": { status: 401, body: { code: "GUEST_SESSION_INVALID" } } });
    await toDetails("clinic");
    fill();
    submit();
    await until(() => journey().textContent!.includes("req_0001"));
    await click(JOURNEY_STRINGS.en.status);
    await until(() => journey().querySelector('.ps-panel [role="alert"]')?.textContent === JOURNEY_STRINGS.en.e_notFound);
    expect(byText(JOURNEY_STRINGS.en.back)).toBeUndefined();
  });

  it("goes back to the times when the price or slot changed, offering no resend", async () => {
    api("clinic", { "/clinic/requests": { status: 409, body: { code: "SLOT_TAKEN" } } });
    await toDetails("clinic");
    fill();
    submit();
    await until(() => journey().querySelector('form [role="alert"]')?.textContent === JOURNEY_STRINGS.en.e_changed);
    expect(journey().querySelector<HTMLButtonElement>("form [type=submit]")!.disabled).toBe(true);
  });
});

describe("journey proxy of the renderer", () => {
  const edge = { "x-kiorly-edge-host": "s.example", "x-kiorly-edge-id": "e", "x-kiorly-edge-ts": "1", "x-kiorly-edge-sig": "s" };
  const upstream = vi.fn(async (_u: URL, _i: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { "set-cookie": "a=b" } }));
  const cfg: HandlerConfig = { enabled: true, apiOrigin: "http://provider.internal", fetch: upstream as unknown as typeof fetch };
  const post = (url: string, over: Partial<SiteRequest> = {}): SiteRequest => ({ method: "POST", url, headers: { ...edge, "content-type": "application/json" }, body: "{}", ...over });
  beforeEach(() => upstream.mockClear());

  it("forwards only what the API needs and returns no upstream header", async () => {
    const out = await handleProviderSite(post(`${BASE}/clinic/requests`, { headers: { ...edge, "content-type": "application/json", cookie: "c=1", authorization: "x", host: "evil", "x-kiorly-guest-session": "g", "idempotency-key": "k".repeat(8), "x-forwarded-for": "1.1.1.1" }, remoteAddress: "10.0.0.1" }), cfg);
    const [url, init] = upstream.mock.calls[0]!;
    expect(url.href).toBe(`http://provider.internal${BASE}/clinic/requests`);
    expect(Object.keys(init.headers as object).sort()).toEqual(["accept", "content-type", "idempotency-key", "x-forwarded-for", "x-kiorly-guest-session", ...Object.keys(edge)].sort());
    expect((init.headers as Record<string, string>)["x-forwarded-for"]).toBe("1.1.1.1");
    expect([out.status, out.headers["cache-control"], out.headers["set-cookie"]]).toEqual([200, "no-store", undefined]);
  });

  it.each([
    ["another API", post("/api/v1/public/provider-sites/journey/../../admin"), 404],
    ["payment", post(`${BASE}/clinic/requests/abcd1234/payment`), 404],
    ["a query string", post(`${BASE}/session?x=1`), 404],
    ["a form body", post(`${BASE}/session`, { headers: { ...edge, "content-type": "application/x-www-form-urlencoded" }, body: "a=1" }), 415],
    ["a huge body", post(`${BASE}/clinic/catalog`, { body: "x".repeat(40_000) }), 413],
    ["PUT", post(`${BASE}/session`, { method: "PUT" }), 405],
    ["no edge signature", post(`${BASE}/session`, { headers: { "content-type": "application/json" } }), 421],
  ])("refuses %s without calling upstream", async (_n, req, status) => {
    expect((await handleProviderSite(req, cfg)).status).toBe(status);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("is closed while the switch is off", async () => {
    expect((await handleProviderSite(post(`${BASE}/session`), { ...cfg, enabled: false })).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("allows exactly the inline script by hash and calls only its own origin", () => {
    const doc = renderDocument(content(true), seo("en"))!;
    const script = /<script>([\s\S]*)<\/script><\/body>/.exec(doc.html)![1]!;
    expect(doc.csp).toContain(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`);
    expect(doc.csp).toContain("connect-src 'self'");
  });
});

describe("client address handed upstream", () => {
  const edge = { "x-kiorly-edge-host": "s.example", "x-kiorly-edge-id": "e", "x-kiorly-edge-ts": "1", "x-kiorly-edge-sig": "s" };
  const sentAddress = async (xff: string | undefined, remoteAddress?: string) => {
    const upstream = vi.fn(async (_u: URL, _i: RequestInit) => new Response("{}"));
    await handleProviderSite({ method: "GET", url: BASE, headers: { ...edge, "x-forwarded-for": xff }, remoteAddress },
      { enabled: true, apiOrigin: "http://provider.internal", fetch: upstream as unknown as typeof fetch });
    return (upstream.mock.calls[0]![1].headers as Record<string, string>)["x-forwarded-for"];
  };

  it.each([
    ["only the ingress entry, never what the visitor wrote before it", "6.6.6.6, 203.0.113.7", "10.0.0.1", "203.0.113.7"],
    ["IPv6", "2001:db8::1", "10.0.0.1", "2001:db8::1"],
    ["the peer when the last entry is not an address", "203.0.113.7, unknown", "10.0.0.1", "10.0.0.1"],
    ["the peer when there is no header", undefined, "10.0.0.1", "10.0.0.1"],
    ["nothing when nothing is an address", "junk", undefined, undefined],
  ])("sends %s", async (_n, xff, peer, expected) => {
    expect(await sentAddress(xff, peer)).toBe(expected);
  });
});

const LINK = `https://app.test.kiorly.example/h/ho_${"a".repeat(22)}`;
const assign = vi.fn();
/** jsdom cannot navigate, so the script gets a window whose `location.assign` is observed. */
const runObserved = (script: string) => new Function("window", script)({ document, sessionStorage: window.sessionStorage, crypto: window.crypto, fetch: window.fetch, location: { assign } });
const caps = (extra: Record<string, unknown>) => ({ "": { body: { products: [{ product: "clinic", open: true }], market: "EG", ...extra } } });

async function toSent(over: Record<string, Answer | Answer[]>, product: Product = "clinic") {
  api(product, over);
  runObserved(load("en"));
  await click(JOURNEY_STRINGS.en[`cta_${product}`]);
  await click(product === "clinic" ? "Visit" : (ITEMS[product].name as { en: string }).en);
  await until(() => journey().querySelector(".ps-times button"));
  (journey().querySelector(".ps-times button") as HTMLButtonElement).click();
  await until(() => document.getElementById("ps-phone"));
}
const posted = () => sent.filter((s) => s.path.endsWith("/requests") && s.method === "POST");

describe("save to my account (B04)", () => {
  beforeEach(() => { sent = []; assign.mockClear(); window.sessionStorage.clear(); });

  it("saves a request: asks for the link with the guest session, follows it, keeps nothing", async () => {
    await toSent({ ...caps({ accountLink: ["clinic", "lab"] }), "/clinic/requests/req_0001/portal-link": { body: { url: LINK, expiresAt: soon() } } });
    fill(); submit();
    await click(JOURNEY_STRINGS.en.save);
    await until(() => assign.mock.calls.length);
    expect(assign).toHaveBeenCalledWith(LINK);
    const call = sent.find((s) => s.path === "/clinic/requests/req_0001/portal-link")!;
    expect([call.method, call.body, call.headers["x-kiorly-guest-session"]]).toEqual(["POST", undefined, "gs-1"]);
    expect(JSON.stringify(window.sessionStorage)).not.toContain("ho_");
    expect(document.body.innerHTML).not.toContain("ho_");
  });

  it("offers nothing unless the server says linking can complete for that product", async () => {
    for (const extra of [{}, { accountLink: ["lab"] }, { accountLink: ["dental"] }]) {
      sent = []; window.sessionStorage.clear();
      await toSent(caps(extra));
      fill(); submit();
      await until(() => journey().textContent!.includes(JOURNEY_STRINGS.en.sent));
      expect(byText(JOURNEY_STRINGS.en.save)).toBeUndefined();
    }
  });

  it("does not follow a link of any other shape, and stops offering when the server refuses", async () => {
    await toSent({ ...caps({ accountLink: ["clinic"] }), "/clinic/requests/req_0001/portal-link": [{ body: { url: "https://evil.example/x" } }, { status: 403, body: { code: "FEATURE_DISABLED" } }] });
    fill(); submit();
    await click(JOURNEY_STRINGS.en.save);
    await until(() => journey().querySelector(".ps-save [role=alert]"));
    await click(JOURNEY_STRINGS.en.save);
    await until(() => journey().querySelector(".ps-save")!.textContent!.includes(JOURNEY_STRINGS.en.saveUnavailable));
    expect(byText(JOURNEY_STRINGS.en.save)!.disabled).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });

  it("sends the phone in international form only", async () => {
    for (const [typed, expected] of [["+20 (100) 000-0009", "+201000000009"], ["00971 50 000 0000", "+971500000000"], ["+\u0662\u0660 100 000 0009", "+201000000009"]]) {
      sent = []; window.sessionStorage.clear();
      await toSent(caps({}));
      fill("Test Person", typed!); submit();
      await until(() => posted().length);
      expect((posted()[0]!.body!.contact as { phone: string }).phone).toBe(expected);
    }
  });

  it("converts an Egyptian mobile on an Egyptian site only after the patient sends again", async () => {
    await toSent(caps({}));
    fill("Test Person", "0100 000 0009"); submit();
    const input = document.getElementById("ps-phone") as HTMLInputElement;
    expect(input.value).toBe("+201000000009");
    expect(document.getElementById("ps-phone-e")!.textContent).toBe(JOURNEY_STRINGS.en.phoneCheck);
    expect(posted()).toEqual([]);
    submit();
    await until(() => posted().length);
  });

  it("rejects ambiguous numbers, and national numbers where the market does not settle the country", async () => {
    for (const [typed, market] of [["0100 000 0009", "AE"], ["1000000009", "EG"], ["02 2345 6789", "EG"], ["+20 (0) 100 000 0009", "EG"], ["+20 0100 000 0009", "EG"], ["+0100 000 0009", "EG"], ["phone", "EG"]]) {
      sent = []; window.sessionStorage.clear();
      await toSent(caps({ market }));
      fill("Test Person", typed!); submit();
      expect(document.getElementById("ps-phone-e")!.textContent, typed).toBe(JOURNEY_STRINGS.en.errPhone);
      expect((document.getElementById("ps-phone") as HTMLInputElement).value).toBe(typed);
      expect(posted()).toEqual([]);
    }
  });
});
