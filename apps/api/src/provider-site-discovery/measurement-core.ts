/**
 * V6-J section 13 measurement. Pure. Definitions are part of the answer, so a number is never shown without its window, denominator, deduplication and attribution.
 * A request is counted in the window it was CREATED in; its outcome is its state now. A phone or WhatsApp click is not captured and never counts as anything.
 * Figures with no capture point are NOT_MEASURED, never zero and never estimated.
 */
export const SMALL_CELL = 5;
export const MAX_WINDOW_DAYS = 92;

export interface RequestFact {
  id: string;
  product: string;
  branchId: string | null;
  /** 'DIRECT' | 'MARKETPLACE' | 'UNKNOWN', from the attribution stored when the request was made. */
  source: 'DIRECT' | 'MARKETPLACE' | 'UNKNOWN';
  /** Opaque and never returned: only for repeat use. */
  ownerKey: string | null;
  confirmed: boolean;
  fulfilled: boolean;
  cancelled: boolean;
  /** null: the product records no no-show. */
  noShow: boolean | null;
  /** null: the product records no rebooking link. */
  rebook: boolean | null;
  /** null: not a guest-originated request. true: the guest later claimed it with Passport. */
  claimed: boolean | null;
  synthetic: boolean;
}
export interface QuoteFact { product: string; actorKey: string; day: string; synthetic: boolean }

export interface Metric { value: number; denominator: number | null; definition: string }
export interface NotMeasured { value: null; status: 'NOT_MEASURED'; reason: string }
const NOT = (reason: string): NotMeasured => ({ value: null, status: 'NOT_MEASURED', reason });

export interface Cell { key: string; requests: number | null; suppressed: boolean }
/** Cells under the threshold are hidden; when only one would be hidden the next smallest goes too, so it cannot be worked out from the total. */
export function breakdown(facts: readonly RequestFact[], by: (f: RequestFact) => string): Cell[] {
  const n = new Map<string, number>();
  for (const f of facts) n.set(by(f), (n.get(by(f)) ?? 0) + 1);
  const hidden = new Set([...n].filter(([, c]) => c < SMALL_CELL).map(([k]) => k));
  if (hidden.size === 1) { const next = [...n].filter(([k]) => !hidden.has(k)).sort((a, b) => a[1] - b[1])[0]; if (next) hidden.add(next[0]); }
  return [...n].sort(([a], [b]) => a.localeCompare(b)).map(([key, c]) => (hidden.has(key) ? { key, requests: null, suppressed: true } : { key, requests: c, suppressed: false }));
}

export interface Window { from: string; to: string }
export function parseWindow(from: string, to: string, now: Date): Window | null {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const end = to || new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  const start = from || new Date(Date.parse(end) - 30 * 86_400_000).toISOString().slice(0, 10);
  if (!day.test(start) || !day.test(end)) return null;
  const span = (Date.parse(end) - Date.parse(start)) / 86_400_000;
  return span > 0 && span <= MAX_WINDOW_DAYS ? { from: start, to: end } : null;
}

export function buildReport(i: { window: Window; production: boolean; renderedViews: ReadonlyArray<{ channel: string; count: number }>; quotes: readonly QuoteFact[]; requests: readonly RequestFact[] }) {
  // the same request read twice counts once
  const unique = [...new Map(i.requests.map((r) => [`${r.product}|${r.id}`, r])).values()];
  const real = unique.filter((r) => !r.synthetic);
  const quotes = new Set(i.quotes.filter((q) => !q.synthetic).map((q) => `${q.product}|${q.actorKey}|${q.day}`)).size;
  const count = (p: (r: RequestFact) => boolean) => real.filter(p).length;
  const metric = (value: number, denominator: number | null, definition: string): Metric => ({ value, denominator, definition });
  const clinicConfirmed = count((r) => r.noShow !== null && (r.confirmed || r.noShow));
  const rebookable = count((r) => r.rebook !== null && r.source === 'DIRECT');
  const guestOrigin = count((r) => r.claimed !== null);
  const owners = new Map<string, number>();
  for (const r of real) if (r.ownerKey) owners.set(r.ownerKey, (owners.get(r.ownerKey) ?? 0) + 1);
  const views = i.renderedViews.reduce((a, v) => a + v.count, 0);
  return {
    window: { from: i.window.from, toExclusive: i.window.to, timezone: 'UTC' },
    dataClass: i.production ? 'LIVE' : 'NON_PRODUCTION',
    commercial: i.production,
    excludedSynthetic: unique.length - real.length,
    metrics: {
      renderedViews: metric(views, null, 'Pages rendered by the service. Edge cache hits are not counted, so this is a lower bound and not a count of people.'),
      branchSelection: NOT('The public page has no branch picker that reports a choice.'),
      actionStart: NOT('The public page has no action flow that reports a start.'),
      quotes: metric(quotes, null, 'Server quotes, one per visitor, product and day.'),
      completions: metric(real.length, quotes || null, 'Requests or orders created, one per request key. A request is not a confirmation.'),
      confirmed: metric(count((r) => r.confirmed), real.length, 'Requests confirmed by the product and not cancelled.'),
      fulfilled: metric(count((r) => r.fulfilled), real.length, 'Requests whose fulfilment is completed.'),
      cancellations: metric(count((r) => r.cancelled), real.length, 'Requests cancelled.'),
      noShows: metric(count((r) => r.noShow === true), clinicConfirmed, 'Clinic bookings marked no-show, out of clinic bookings confirmed or no-show. Other products record none.'),
      directRebookings: metric(count((r) => r.rebook === true && r.source === 'DIRECT'), rebookable, 'Direct requests linked to an earlier one (clinic, laboratory, pharmacy).'),
      passportActivations: metric(count((r) => r.claimed === true), guestOrigin, 'Guest requests later claimed with Passport (clinic, laboratory, pharmacy, nursing).'),
      repeatUse: metric([...owners.values()].filter((c) => c > 1).length, owners.size, 'Requesters with two or more requests in the window, out of all requesters.'),
    },
    attribution: 'Source is the one stored with each request when it was made; a later link or parameter never changes it.',
    breakdown: { bySource: breakdown(real, (r) => r.source), byBranch: breakdown(real, (r) => r.branchId ?? 'NO_BRANCH'), byProduct: breakdown(real, (r) => r.product), smallCellThreshold: SMALL_CELL },
    viewsByChannel: Object.fromEntries(['DIRECT_SUBDOMAIN', 'DIRECT_CUSTOM_DOMAIN'].map((c) => [c, i.renderedViews.filter((v) => v.channel === c).reduce((a, v) => a + v.count, 0)])),
  };
}
export type MeasurementReport = ReturnType<typeof buildReport>;
