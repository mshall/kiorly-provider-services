// Ported from kiorly-marketplace apps/web/src/provider-site at 86b8c72b (PR #499, V6-B12R). This is the only copy: the Marketplace one is removed (S3).
/**
 * The patient journey in the visitor's browser (V6 B02). The renderer inlines `journeyClient.toString()` into the page under a CSP hash, so this ONE function
 * must be self-contained: no imports, no module-level values, no classes. Everything it shows is written with textContent, never as markup.
 * It talks only to the same-origin journey routes of provider-services. Name and phone live in the form and the request body only.
 */
export function journeyClient(win: Window & typeof globalThis): void {
  const doc = win.document;
  const root = doc.getElementById("ps-journey");
  const cfgEl = doc.getElementById("ps-journey-config");
  if (!root || !cfgEl) return;
  const cfg = JSON.parse(cfgEl.textContent || "{}") as { locale: string; t: Record<string, string>; contact: boolean };
  const t = cfg.t;
  const locale = cfg.locale;
  const BASE = "/api/v1/public/provider-sites/journey";
  const STORE = "kiorly-psj";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Any = any; // the API's answers: every field is checked where it is used
  type Child = Node | string | null | undefined | false;
  interface Saved { session?: { id: string; until: string }; requests: Array<{ product: string; id: string }>; pending?: string }
  interface Choice { ref: string; name: Any; detail?: string; item: Any; disabled?: string }

  // ───────── storage: session id and request numbers only, never anything about the person ─────────
  let memory: Saved = { requests: [] };
  const load = (): Saved => {
    try { const raw = win.sessionStorage.getItem(STORE); if (raw) { const v = JSON.parse(raw) as Saved; if (Array.isArray(v.requests)) return v; } } catch { /* private mode */ }
    return memory;
  };
  const save = (change: (s: Saved) => void): void => {
    const s = load(); change(s); memory = s;
    try { win.sessionStorage.setItem(STORE, JSON.stringify(s)); } catch { /* memory only */ }
  };
  const newKey = (): string => {
    const b = win.crypto.getRandomValues(new Uint8Array(18));
    return Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("");
  };

  // ───────── DOM ─────────
  const el = (tag: string, attrs: Record<string, string> = {}, ...kids: Child[]): HTMLElement => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    for (const c of kids) if (c) n.append(c);
    return n;
  };
  const button = (label: string, on: (b: HTMLButtonElement) => void, cls = "ps-btn"): HTMLButtonElement => {
    const b = el("button", { type: "button", class: cls }, label) as HTMLButtonElement;
    b.addEventListener("click", () => on(b));
    return b;
  };
  /** Product text exists in ar and en only: it is shown in its own language, marked as such. */
  const named = (v: Any, tag = "span"): HTMLElement => {
    if (typeof v === "string") return el(tag, { dir: "auto" }, v);
    for (const l of [locale, "en", "ar"]) if (v && typeof v[l] === "string" && v[l]) return el(tag, { lang: l, dir: "auto" }, v[l]);
    return el(tag);
  };
  const money = (minor: unknown, currency: unknown): string => {
    if (typeof minor !== "number" || typeof currency !== "string") return "";
    try { const f = new Intl.NumberFormat(locale, { style: "currency", currency }); return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2)); } catch { return ""; }
  };
  const when = (iso: unknown): string => {
    if (typeof iso !== "string" || Number.isNaN(Date.parse(iso))) return "";
    return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
  };
  const row = (label: string, value: Child): HTMLElement | null => (value ? el("div", { class: "ps-row" }, el("dt", {}, label), el("dd", {}, value)) : null);

  const live = el("p", { class: "ps-live", role: "status", "aria-live": "polite" });
  const notices = el("div");
  const menu = el("div", { class: "ps-menu" });
  const panel = el("div", { class: "ps-panel" });
  const mine = el("div", { class: "ps-mine" });
  root.append(el("h2", {}, t.heading!), notices, menu, live, panel, mine);

  /** Each step replaces the panel and takes focus, so keyboard and screen reader users follow along. A late answer of an abandoned step is dropped. */
  let turn = 0;
  const show = (title: string, ...kids: Child[]): void => {
    const h = el("h3", { tabindex: "-1" }, title);
    panel.replaceChildren(h, ...(kids.filter(Boolean) as Node[]));
    live.textContent = "";
    h.focus();
  };
  const busy = (text = t.loading!): void => { live.textContent = text; panel.setAttribute("aria-busy", "true"); };
  const idle = (): void => { live.textContent = ""; panel.removeAttribute("aria-busy"); };
  const contactLink = (): HTMLElement | null => (cfg.contact ? el("a", { href: "#contact", class: "ps-link" }, t.useContact!) : null);

  /** Set from the capabilities answer: products whose request can be saved to a Kiorly account right now, and the site's market. Never stored. */
  let linkable: string[] = [];
  let market = "";
  /**
   * The request is matched to an account by its phone number, so it is collected in international form. No country is guessed: only an Egyptian mobile typed
   * on a site of the Egyptian market is converted, and then the patient sees the result and sends again.
   */
  const phoneOf = (raw: string): { phone: string; typed: boolean } | null => {
    const s = raw
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
      .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
      .trim();
    if (!/^\+?[0-9 ().-]+$/.test(s) || /\(\s*0\s*\)/.test(s)) return null; // "+20 (0) 10..." has two readings
    const d = s.replace(/[ ().-]/g, "").replace(/^00/, "+");
    if (/^\+[1-9][0-9]{7,14}$/.test(d)) return /^\+200/.test(d) ? null : { phone: d, typed: true };
    if (market === "EG" && /^01[0125][0-9]{8}$/.test(d)) return { phone: "+2" + d, typed: false };
    return null;
  };

  // ───────── API ─────────
  interface Fail { status: number; code: string; closed: boolean; retryAfter?: number }
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Any> => {
    let res: Response;
    let data: Any;
    try {
      res = await win.fetch(BASE + path, {
        method, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      data = await res.json();
    } catch { throw { status: 0, code: "NETWORK", closed: false } satisfies Fail; }
    if (!res.ok) throw { status: res.status, code: String(data?.code ?? ""), closed: data?.closed === true || data?.details?.closed === true, retryAfter: data?.retryAfterSec ?? data?.details?.retryAfterSec } satisfies Fail;
    return data;
  };
  const session = async (): Promise<string> => {
    const s = load().session;
    if (s && Date.parse(s.until) > Date.now()) return s.id;
    const a = await call("POST", "/session");
    save((v) => { v.session = { id: a.guestSession, until: a.expiresAt }; });
    return a.guestSession;
  };
  const dropSession = (): void => save((v) => { delete v.session; });
  const guest = async (): Promise<Record<string, string>> => ({ "x-kiorly-guest-session": await session() });

  const kind = (f: Fail): string => {
    if (f.status === 429) return "e_rate";
    if (f.code === "GUEST_SESSION_INVALID") return "e_session";
    if (f.code === "IN_PROGRESS") return "e_busy";
    if (f.code === "IDEMPOTENCY_MISMATCH") return "e_mismatch";
    if (f.code === "REQUEST_NOT_FOUND") return "e_notFound";
    if (/^(SLOT_|QUOTE_|PRICE_)/.test(f.code)) return "e_changed";
    if (f.closed || f.status === 403 || f.code === "SITE_NOT_AVAILABLE" || f.code === "PRODUCT_NOT_AVAILABLE") return f.code === "TEMPORARILY_UNAVAILABLE" ? "e_temporary" : "e_closed";
    if (f.status === 400) return "e_validation";
    if (f.status === 0 || f.status >= 500) return "e_temporary";
    return "e_refused";
  };
  const problem = (f: Fail): string => t[kind(f)]! + (f.status === 429 && f.retryAfter ? ` (${f.retryAfter}s)` : "");
  const alertBox = (text: string): HTMLElement => el("p", { role: "alert", class: "ps-error", tabindex: "-1" }, text);
  /** A failed read step: say what happened and offer only what can work (retry, choose again, contact). */
  const fail = (f: Fail, retry: () => void, restart: () => void): void => {
    idle();
    const k = kind(f);
    if (k === "e_session") dropSession();
    const again = k === "e_temporary" || k === "e_rate" || k === "e_busy" || k === "e_validation";
    show(t.heading!, alertBox(problem(f)), again ? button(t.retry!, retry) : null, k === "e_changed" || k === "e_session" ? button(t.back!, restart) : null, contactLink());
  };
  const step = async <T>(work: () => Promise<T>, done: (v: T) => void, retry: () => void, restart: () => void): Promise<void> => {
    const mine_ = ++turn;
    busy();
    try { const v = await work(); if (mine_ !== turn) return; idle(); done(v); } catch (e) { if (mine_ === turn) fail(e as Fail, retry, restart); }
  };

  // ───────── catalog ─────────
  const choose = (title: string, choices: Choice[], pick: (c: Choice) => void, extra: Child[] = []): void => {
    const list = el("ul", { class: "ps-choices" });
    for (const c of choices) {
      const b = button("", () => pick(c), "ps-choice");
      b.append(named(c.name, "strong"), c.detail ? el("span", {}, c.detail) : "", c.disabled ? el("em", {}, c.disabled) : "");
      if (c.disabled) b.disabled = true;
      list.append(el("li", {}, b));
    }
    show(title, ...extra, choices.length ? list : el("p", {}, t.noServices!), choices.length ? null : contactLink());
  };
  const price = (minor: unknown, currency: unknown): string => money(minor, currency) || t.priceLater!;
  const mins = (n: unknown): string => (typeof n === "number" ? `${n} ${t.minutes}` : "");
  const join = (...p: Array<string | false | null | undefined>): string => p.filter(Boolean).join(" · ");
  const label = (v: Any): string => named(v).textContent || "";

  const toChoices = (product: string, items: Any[]): Choice[] => {
    if (product === "clinic") {
      return items.flatMap((p) => (p.services ?? []).map((s: Any) => ({ ref: s.ref, name: s.name, item: { ...s, practitioner: p.name }, detail: join(label(p.name), label(p.branchName), money(s.priceMinor, s.currency), mins(s.durationMinutes)) })));
    }
    return items.flatMap((i): Choice[] => {
      if (product === "radiology") return [{ ref: i.examRef, name: i.name, item: i, detail: join(price(i.price?.amountMinor, i.price?.currency), mins(i.durationMinutes)), ...(i.equipment?.available === false ? { disabled: t.servicePaused! } : {}) }];
      if (product === "nursing") return [{ ref: i.ref, name: i.name, item: i, detail: join(label(i.provider?.name), money(i.price?.totalMinor ?? i.price?.perVisitMinor, i.price?.currency), mins(i.durationMinutes)) }];
      if (product === "pharmacy") return [{ ref: i.ref, name: i.name, item: i, detail: join(i.strength, i.form, i.pack, money(i.priceMinor, i.currency)), ...(i.purchasable === true ? {} : { disabled: i.availability === "OUT_OF_STOCK" ? t.outOfStock! : t.servicePaused! }) }];
      if (product === "dental") {
        // follow-ups and treatment sessions need a signed-in patient: not offered here
        if (i.serviceKind === "FOLLOW_UP" || i.serviceKind === "TREATMENT_SESSION") return [];
        if (!i.paused && i.serviceKind !== "URGENT_REQUEST" && i.bookableOnline !== true) return [];
        return [{ ref: i.ref, name: i.name, item: i, detail: join(money(i.priceMinor, i.currency), mins(i.durationMinutes)), ...(i.paused ? { disabled: t.servicePaused! } : {}) }];
      }
      return [{ ref: i.ref, name: i.name, item: i, detail: join(label(i.branchName), money(i.priceMinor, i.currency)) }];
    });
  };

  const catalog = (product: string): void => {
    const restart = () => catalog(product);
    const searchable = product === "pharmacy" || product === "lab";
    let choices: Choice[] = [];
    let extras: Any = {};
    const page = (search: string, cursor?: string): void => {
      void step(
        () => call("POST", `/${product}/catalog`, { locale, ...(search ? { search } : {}), ...(cursor ? { cursor } : {}) }),
        (a: Any) => {
          if (a.booking && a.booking.active === false) { show(t["cta_" + product]!, el("p", {}, t.closedProduct!), contactLink()); return; }
          if (!cursor) { choices = []; extras = a; }
          choices = choices.concat(toChoices(product, Array.isArray(a.items) ? a.items : []));
          let form: HTMLElement | null = null;
          if (searchable) {
            const input = el("input", { type: "search", id: "ps-q", maxlength: "80", value: search }) as HTMLInputElement;
            form = el("form", { role: "search", class: "ps-search" }, el("label", { for: "ps-q" }, t.search!), input, el("button", { type: "submit", class: "ps-btn" }, t.searchGo!));
            form.addEventListener("submit", (e) => { e.preventDefault(); page(input.value.trim()); });
          }
          choose(t.chooseService!, choices, (c) => picked(product, c, extras, restart), [form]);
          if (a.nextCursor) panel.append(button(t.more!, () => page(search, a.nextCursor)));
        },
        () => page(search, cursor),
        restart,
      );
    };
    page("");
  };

  // ───────── choices between service and time ─────────
  const select = (id: string, text: string, options: Array<[string, string]>): [HTMLElement, HTMLSelectElement] => {
    const s = el("select", { id }) as HTMLSelectElement;
    for (const [value, shown] of options) s.append(el("option", { value }, shown));
    return [el("div", { class: "ps-field" }, el("label", { for: id }, text), s), s];
  };
  interface Plan { product: string; item: Any; ref: string; restart: () => void; district?: string; careNeed?: string; qty?: number; option?: Any; quote?: Any }

  const picked = (product: string, c: Choice, extras: Any, restart: () => void): void => {
    const p: Plan = { product, item: c.item, ref: c.ref, restart };
    if (product === "nursing") {
      const [a, area] = select("ps-area", t.area!, (extras.coverage?.districts ?? []).map((d: string) => [d, d]));
      const [n, need] = select("ps-need", t.careNeed!, (extras.careNeeds ?? []).map((d: string) => [d, d.toLowerCase().replace(/_/g, " ")]));
      need.setAttribute("lang", "en");
      if (!area.options.length || !need.options.length) { show(t.chooseArea!, el("p", {}, t.closedProduct!), contactLink()); return; }
      show(t.chooseArea!, el("p", {}, t.noAddress!), a, n, button(t.continue!, () => { p.district = area.value; p.careNeed = need.value; times(p); }), button(t.back!, restart, "ps-link"));
      return;
    }
    if (product === "pharmacy") {
      const [q, qty] = select("ps-qty", t.quantity!, Array.from({ length: 10 }, (_, i) => [String(i + 1), String(i + 1)]));
      show(t.quantity!, named(c.name, "p"), el("p", {}, t.pickupOnly!), q, button(t.continue!, () => { p.qty = Number(qty.value); times(p); }), button(t.back!, restart, "ps-link"));
      return;
    }
    if (product === "dental" && c.item.serviceKind === "URGENT_REQUEST") {
      const refs: string[] = c.item.branchRefs ?? [];
      void step(() => call("POST", "/dental/catalog", { locale, category: "branches" }), (a: Any) => {
        const [f, branch] = select("ps-branch", t.branch!, (a.items ?? []).filter((b: Any) => refs.includes(b.ref)).map((b: Any) => [b.ref, label(b.name) || b.ref]));
        if (!branch.options.length) { show(t.chooseBranch!, el("p", {}, t.closedProduct!), contactLink()); return; }
        show(t.chooseBranch!, el("p", { class: "ps-warning" }, t.urgentNotice!), f, button(t.continue!, () => { p.option = { resourceRef: `branch:${branch.value}` }; quote(p); }), button(t.back!, restart, "ps-link"));
      }, () => picked(product, c, extras, restart), restart);
      return;
    }
    if (product === "radiology" && (c.item.branchIds?.length ?? 0) > 1) {
      const [f, branch] = select("ps-branch", t.branch!, c.item.branchIds.map((b: string) => [b, b]));
      show(t.chooseBranch!, f, button(t.continue!, () => { p.option = { branchId: branch.value }; times(p); }), button(t.back!, restart, "ps-link"));
      return;
    }
    times(p);
  };

  // ───────── availability ─────────
  const times = (p: Plan): void => {
    const from = new Date();
    const branchId: string | undefined = p.product === "radiology" ? p.option?.branchId : undefined;
    void step(
      () => call("POST", `/${p.product}/availability`, {
        locale, serviceRef: p.ref, from: from.toISOString(), to: new Date(from.getTime() + 14 * 86_400_000).toISOString(),
        ...(p.district ? { district: p.district } : {}), ...(branchId ? { branchId } : {}),
      }),
      (a: Any) => {
        const found: Any[] = Array.isArray(a.options) ? a.options : [];
        // delivery needs an address this page does not collect
        const options = p.product === "pharmacy" ? found.filter((o) => o.method === "PICKUP") : found;
        if (!options.length) {
          const why = a.emptyReason === "BRANCH_CLOSED" ? t.branchClosed! : a.emptyReason === "SERVICE_PAUSED" ? t.servicePaused! : t.noAvailability!;
          show(t.chooseTime!, el("p", {}, why), button(t.back!, p.restart), contactLink());
          return;
        }
        if (p.product === "pharmacy") { quote(p); return; }
        const list = el("ul", { class: "ps-choices ps-times" });
        for (const o of options.slice(0, 40)) list.append(el("li", {}, button(when(o.startsAt), () => { p.option = { ...p.option, ...o }; quote(p); }, "ps-choice")));
        show(t.chooseTime!, list, button(t.back!, p.restart, "ps-link"));
      },
      () => times(p),
      p.restart,
    );
  };

  // ───────── quote and details ─────────
  const quoteBody = (p: Plan): Record<string, unknown> => {
    const o = p.option ?? {};
    if (p.product === "pharmacy") return { locale, serviceRefs: [], lines: [{ ref: p.ref, qty: p.qty }] };
    if (p.product === "nursing") return { locale, serviceRefs: [p.ref], district: p.district };
    if (p.product === "radiology") return { locale, serviceRefs: [p.ref], ...(o.branchId ? { branchId: o.branchId } : {}) };
    const resourceRef = o.resourceRef ?? o.slotRef;
    return { locale, serviceRefs: [p.ref], ...(resourceRef ? { resourceRef } : {}) };
  };
  const quote = (p: Plan): void => {
    void step(
      async () => {
        const send = async () => call("POST", `/${p.product}/quote`, quoteBody(p), await guest());
        try { return await send(); } catch (e) {
          if ((e as Fail).code !== "GUEST_SESSION_INVALID") throw e;
          dropSession();
          return send();
        }
      },
      (q: Any) => details({ ...p, quote: q }),
      () => quote(p),
      p.restart,
    );
  };

  const summary = (p: Plan): HTMLElement => {
    const q = p.quote;
    const unpriced = q.estimate === true && q.total.amountMinor === 0;
    const code = typeof q.cancellationTerms === "string" && /^[A-Z_]+$/.test(q.cancellationTerms);
    return el("dl", { class: "ps-summary" },
      row(t.chooseService!, named(p.item.name)),
      row(t.when!, when(p.option?.startsAt)),
      row(t.total!, unpriced ? t.priceLater! : money(q.total.amountMinor, q.total.currency)),
      row(t.fees!, (q.mandatoryFees ?? []).map((f: Any) => money(f.amount?.amountMinor, f.amount?.currency)).join(" + ")),
      row(t.deposit!, q.deposit?.required ? money(q.deposit.amountMinor, q.total.currency) : ""),
      row(t.duration!, mins(q.durationMinutes)),
      row(t.cancellation!, q.cancellationTerms ? el("span", { dir: "auto" }, code ? q.cancellationTerms.toLowerCase().replace(/_/g, " ") : q.cancellationTerms) : null),
      row(t.preparation!, Array.isArray(q.preparation) && q.preparation.length ? el("span", { dir: "auto" }, q.preparation.map((v: Any) => (typeof v === "string" ? v : label(v))).join(" · ")) : p.item.preparation?.text ? named(p.item.preparation.text) : null),
      row(t.validUntil!, when(q.validUntil)),
    );
  };

  const details = (p: Plan): void => {
    const key = newKey(); // one key for this patient action: every retry of it reuses it
    let sending = false;
    const field = (id: string, text: string, attrs: Record<string, string>): [HTMLElement, HTMLInputElement, HTMLElement] => {
      const input = el("input", { id, name: id, required: "", "aria-describedby": `${id}-e`, ...attrs }) as HTMLInputElement;
      const error = el("span", { id: `${id}-e`, class: "ps-error" });
      return [el("div", { class: "ps-field" }, el("label", { for: id }, text), input, error), input, error];
    };
    const [nameBox, name, nameError] = field("ps-name", t.name!, { type: "text", autocomplete: "name", maxlength: "80" });
    const [phoneBox, phone, phoneError] = field("ps-phone", t.phone!, { type: "tel", autocomplete: "tel", inputmode: "tel", maxlength: "24", dir: "ltr" });
    const consent = el("input", { type: "checkbox", id: "ps-consent", required: "", "aria-describedby": "ps-consent-e" }) as HTMLInputElement;
    const consentError = el("span", { id: "ps-consent-e", class: "ps-error" });
    const submit = el("button", { type: "submit", class: "ps-btn" }, t.send!) as HTMLButtonElement;
    const outcome = el("div");
    const form = el("form", { novalidate: "", class: "ps-form" }, nameBox, phoneBox,
      el("div", { class: "ps-check" }, consent, el("label", { for: "ps-consent" }, t.consent!), consentError), submit, outcome);

    const mark = (input: HTMLInputElement, error: HTMLElement, text: string): boolean => {
      error.textContent = text;
      input.setAttribute("aria-invalid", text ? "true" : "false");
      return !text;
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (sending) return;
      const n = name.value.trim();
      const read = phoneOf(phone.value);
      const ph = read?.phone ?? "";
      const okName = mark(name, nameError, n.length >= 2 && !/[<>]/.test(n) ? "" : t.errName!);
      const okPhone = mark(phone, phoneError, !read ? t.errPhone! : read.typed ? "" : t.phoneCheck!);
      if (read && !read.typed) phone.value = read.phone;
      const okConsent = mark(consent, consentError, consent.checked ? "" : t.errConsent!);
      if (!(okName && okPhone && okConsent)) { (!okName ? name : !okPhone ? phone : consent).focus(); return; }
      sending = true;
      submit.disabled = true;
      outcome.replaceChildren();
      busy(t.sending);
      void send(n, ph);
    });

    const send = async (n: string, ph: string): Promise<void> => {
      const o = p.option ?? {};
      const extra: Record<string, unknown> = {};
      if (p.product === "radiology") Object.assign(extra, { slotRef: o.slotRef, startsAt: o.startsAt });
      if (p.product === "nursing") {
        const start = Date.parse(o.startsAt);
        const end = Math.max(Date.parse(o.arrivalWindowEndsAt) || 0, start + (p.quote.durationMinutes || 0) * 60_000);
        Object.assign(extra, { careNeed: p.careNeed, preferredFrom: o.startsAt, preferredTo: new Date(end).toISOString() });
      }
      try {
        const headers = { ...(await guest()), "idempotency-key": key };
        save((v) => { v.pending = p.product; });
        const a = await call("POST", `/${p.product}/requests`, { locale, quoteId: p.quote.quoteId, consent: true, contact: { name: n, phone: ph }, ...extra }, headers);
        save((v) => { delete v.pending; v.requests = [{ product: p.product, id: a.requestId }, ...v.requests.filter((r) => r.id !== a.requestId)].slice(0, 10); });
        idle();
        (form as HTMLFormElement).reset();
        sent(p, a);
        list();
      } catch (err) {
        const f = err as Fail;
        const k = kind(f);
        // only a lost or server-side failure leaves it unknown whether the request arrived
        if (f.status !== 0 && f.status < 500) save((v) => { delete v.pending; });
        idle();
        if (k === "e_session") dropSession();
        const again = k === "e_temporary" || k === "e_rate" || k === "e_busy" || k === "e_validation";
        sending = false;
        submit.disabled = !again;
        const alert = alertBox(problem(f));
        outcome.replaceChildren(alert, k === "e_changed" || k === "e_session" ? button(t.back!, p.restart) : "", again ? "" : contactLink() ?? "");
        alert.focus();
      }
    };

    show(t.review!,
      summary(p),
      p.quote.estimate ? el("p", {}, t.estimate!) : null,
      p.product === "radiology" && p.item.referralRequired ? el("p", { class: "ps-warning" }, t.referral!) : null,
      p.product === "dental" && p.item.urgentNotice ? el("p", { class: "ps-warning" }, t.urgentNotice!) : null,
      p.product === "nursing" ? el("p", {}, t.noAddress!) : null,
      el("h4", {}, t.details!), form, button(t.back!, p.restart, "ps-link"));
  };

  const sent = (p: Plan, a: Any): void => {
    show(t.sent!,
      el("dl", { class: "ps-summary" },
        row(t.reference!, el("bdi", { dir: "ltr" }, String(a.requestId))),
        row(t.status!, t["s_" + a.state] ?? ""),
        row(t.expected!, a.expectedResponse ? el("span", { dir: "auto" }, String(a.expectedResponse)) : null),
        row(t.lapses!, a.paymentRequired ? when(a.reservationExpiresAt) : "")),
      a.paymentRequired ? el("p", { class: "ps-warning" }, t.payNotTaken!) : null,
      button(t.status!, () => status(p.product, a.requestId)), saveAction(p.product, a.requestId), contactLink());
  };

  // ───────── save to a Kiorly account ─────────
  /** The link is single-use and short-lived: it is followed at once and never shown, stored or logged. */
  const saveAction = (product: string, id: string): HTMLElement | null => {
    if (!linkable.includes(product)) return null;
    const outcome = el("div");
    const go = async (b: HTMLButtonElement): Promise<void> => {
      b.disabled = true;
      outcome.replaceChildren();
      try {
        const a = await call("POST", `/${product}/requests/${encodeURIComponent(id)}/portal-link`, undefined, await guest());
        if (!/^https:\/\/[a-z0-9.-]+\/h\/ho_[A-Za-z0-9_-]{22}$/.test(String(a.url))) throw { status: 0, code: "BAD_ANSWER", closed: false } satisfies Fail;
        win.location.assign(a.url);
      } catch (e) {
        const f = e as Fail;
        b.disabled = f.status === 403 || f.status === 404;
        if (f.code === "GUEST_SESSION_INVALID") dropSession();
        const alert = alertBox(b.disabled || f.code === "GUEST_SESSION_INVALID" ? t.saveUnavailable! : problem(f));
        outcome.replaceChildren(alert);
        alert.focus();
      }
    };
    return el("div", { class: "ps-save" }, el("p", {}, t.saveHint!), button(t.save!, (b) => void go(b), "ps-btn ps-secondary"), outcome);
  };

  // ───────── status and cancel ─────────
  const status = (product: string, id: string): void => {
    const retry = () => status(product, id);
    const restart = () => { panel.replaceChildren(); };
    const read = async () => {
      try { return await call("GET", `/${product}/requests/${encodeURIComponent(id)}`, undefined, await guest()); } catch (e) {
        if ((e as Fail).code !== "GUEST_SESSION_INVALID") throw e;
        dropSession(); // a new session cannot open an old request: say that, not "choose a time again"
        throw { status: 404, code: "REQUEST_NOT_FOUND", closed: false } satisfies Fail;
      }
    };
    void step(read, (v: Any) => view(product, v), retry, restart);
  };
  const view = (product: string, v: Any): void => {
    const open = ["RECEIVED", "UNDER_REVIEW", "CONFIRMED"].includes(v.request) && v.fulfillment === "NOT_STARTED";
    show(t.status!,
      el("dl", { class: "ps-summary" },
        row(t.reference!, el("bdi", { dir: "ltr" }, String(v.requestId))),
        row(t.status!, t["s_" + v.request] ?? String(v.request)),
        row(t.payment!, t["p_" + v.payment] ?? ""),
        row(t.when!, when(v.startsAt)),
        row(t.updated!, when(v.updatedAt))),
      v.payment === "PENDING" ? el("p", { class: "ps-warning" }, t.payNotTaken!) : null,
      button(t.refresh!, () => status(product, v.requestId)),
      open ? button(t.cancel!, () => confirmCancel(product, v), "ps-btn ps-secondary") : null,
      saveAction(product, v.requestId),
      contactLink());
  };
  const confirmCancel = (product: string, v: Any): void => {
    const key = newKey();
    const reasons = ["CHANGED_PLANS", "BOOKED_ELSEWHERE", "OTHER"];
    const [f, reason] = select("ps-reason", t.reason!, reasons.map((r) => [r, t["reason_" + r]!]));
    const go = (): void => {
      void step(
        async () => call("POST", `/${product}/requests/${encodeURIComponent(v.requestId)}/cancel`, { locale, reason: reason.value }, { ...(await guest()), "idempotency-key": key }),
        (after: Any) => view(product, after),
        go,
        () => status(product, v.requestId),
      );
    };
    show(t.cancel!, f, button(t.confirmCancel!, (b) => { b.disabled = true; go(); }), button(t.keep!, () => view(product, v), "ps-btn ps-secondary"));
  };
  const list = (): void => {
    const all = load().requests;
    mine.replaceChildren();
    if (!all.length) return;
    const ul = el("ul", { class: "ps-choices" });
    for (const r of all) {
      const b = button("", () => status(r.product, r.id), "ps-choice");
      b.append(el("strong", {}, t["cta_" + r.product] ?? r.product), el("bdi", { dir: "ltr" }, r.id));
      ul.append(el("li", {}, b));
    }
    mine.append(el("h3", {}, t.yourRequests!), ul);
  };

  // ───────── start ─────────
  /** The provider's own "call to action" keeps its wording only once it leads to a journey that is open. */
  const upgrade = (): void => {
    for (const a of Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[data-ps-cta]"))) {
      a.textContent = a.getAttribute("data-ps-cta");
      a.setAttribute("href", "#ps-journey");
      a.removeAttribute("hidden");
    }
  };
  const start = async (): Promise<void> => {
    const pending = load().pending;
    if (pending) {
      const box = el("div", { role: "alert", class: "ps-warning" }, el("p", {}, t.unsure!));
      box.append(button(t.dismiss!, () => { save((v) => { delete v.pending; }); box.remove(); }));
      notices.append(box);
    }
    let caps: Any;
    try { caps = await call("GET", ""); } catch (e) {
      const f = e as Fail;
      // switched off, or not a site that takes requests: the page offers no journey at all
      if (f.code === "FEATURE_DISABLED" || f.code === "SITE_NOT_AVAILABLE") { if (!pending) root.setAttribute("hidden", ""); return; }
      root.removeAttribute("hidden");
      const again = button(t.retry!, () => { box.remove(); void start(); });
      const box = el("div", {}, alertBox(problem(f)), again, contactLink());
      menu.replaceChildren(box);
      return;
    }
    linkable = Array.isArray(caps.accountLink) ? caps.accountLink.filter((x: Any) => x === "clinic" || x === "lab") : [];
    market = typeof caps.market === "string" ? caps.market : "";
    const products: Any[] = (Array.isArray(caps.products) ? caps.products : []).filter((x: Any) => typeof t["cta_" + x.product] === "string");
    if (!products.length && !load().requests.length) { if (!pending) root.setAttribute("hidden", ""); return; }
    root.removeAttribute("hidden");
    menu.replaceChildren();
    for (const x of products) {
      if (x.open === true) menu.append(button(t["cta_" + x.product]!, () => catalog(x.product), "ps-btn ps-cta"));
      else menu.append(el("div", { class: "ps-closed" }, el("strong", {}, t["cta_" + x.product]!), el("p", {}, t.closedProduct!), contactLink()));
    }
    if (products.some((x) => x.open === true)) upgrade();
    list();
  };
  void start();
}
