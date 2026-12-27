import { type StaffRequestRow, newJourney, type CallContext, type Quote, type RequestAck, type StatusView } from '../provider-sites/provider-sites-public';
import {
  GUEST_PREFIX, LAB_PRODUCT, MAX_TESTS_PER_ORDER, PAGE_SIZE, QUOTE_TTL_MS, REQUEST_TTL_DAYS, actorKeyOf, addressHash, decideHome, deriveAxes, guestSessionHash, isMissedVisit, isOpenJourney, mapLine, normaliseText,
  normaliseWindow, outstandingTasks, panelsAt, parseRef, phoneHash, priceFromLab, refOf, releaseView, scoreTest, searchTests, syncJourney, usableSlots, validContact,
  type CollectionType, type HomeAddress, type LabTestRow, type Ref, type SlotRow,
} from './lab-site-core';
import {
  LabStoreConflict, type LabBookingSnapshot, type LabSiteDeps, type LabSiteOrderRecord, type LabTarget, type RequestLine, type ServiceRequestRecord, type SiteScope, type StoredQuote,
} from './lab-site.ports';

/** A refusal the patient can act on. The adapter turns it into a typed AdapterError; `code` is stable and never carries another tenant's data. */
export class LabSiteError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); }
}
const fail = (code: string, message = code, detail?: Record<string, unknown>): never => { throw new LabSiteError(code, message, detail); };
const iso = (d: Date): string => d.toISOString();
const text = (en: string | null, ar: string | null): { en?: string; ar?: string } => ({ ...(en ? { en } : {}), ...(ar ? { ar } : {}) });
const TERMINAL = ['DECLINED', 'EXPIRED', 'CANCELLED'];
const OPEN_REQUEST: ServiceRequestRecord['state'][] = ['RECEIVED', 'NEEDS_STAFF', 'APPROVED'];
/** Closed set of specimen rejection codes (the lab's own list). Anything else is stored as OTHER: no free text from an event is ever shown to a patient. */
export const REJECTION_CODES = ['HAEMOLYSED', 'INSUFFICIENT_VOLUME', 'MISLABELLED', 'WRONG_CONTAINER', 'CLOTTED', 'LIPAEMIC', 'LEAKED', 'UNLABELLED', 'TEMPERATURE_EXCURSION', 'STABILITY_EXCEEDED', 'OTHER'] as const;
const LAB_STAGE: Record<string, number> = { AWAITING_COLLECTION: 0, COLLECTED: 1, IN_LAB: 2, PARTIALLY_RESULTED: 2, AWAITING_VALIDATION: 2, VALIDATED: 3, RELEASED: 4 };
export type LabSiteEvent =
  | { eventId: string; bookingId: string; type: 'STATUS'; nextStatus: string }
  | { eventId: string; bookingId: string; type: 'SPECIMEN_REJECTED'; reasonCode: string }
  | { eventId: string; bookingId: string; type: 'RECOLLECTED' };
export interface StaffScope extends SiteScope { reviewerSub: string }
export type LineDecision = { kind: 'MAP'; code: string } | { kind: 'DECLINE' };

/**
 * V6-G: the Laboratory journey from test selection to released results, expressed over the EXISTING lab system (LabService books, takes payment through Kiorly Pay and submits the order to
 * the Lab; the Lab owns collection, transport, receipt, rejection and release; results reach the patient vault as signed versions). This class owns only what a provider site adds: scope and
 * isolation, server pricing, the service-request intake with staff review, direct attribution, the guest identity, the site-side journey record and the safe presentation of released reports.
 */
export class LabSiteService {
  constructor(private readonly d: LabSiteDeps) {}

  // ───────────── scope and gates ─────────────
  private scopeOf(ctx: CallContext): SiteScope { return { siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId }; }
  private async target(s: SiteScope): Promise<LabTarget> {
    const t = await this.d.backend.scope(s);
    if (!t.labIds.length) fail('LAB_NOT_CONNECTED', 'No laboratory is connected to this site');
    return t;
  }
  /** A published page is not an active storefront: booking is live only while the site serves AND the lab capability is on for this organisation. */
  private async storefront(siteId: string, t: LabTarget): Promise<{ active: boolean; reason: string | null }> {
    const f = await this.d.siteFacts(siteId);
    if (!f || !f.siteServes || !f.canonicalHost) return { active: false, reason: 'SITE_NOT_SERVING' };
    const a = await this.d.backend.availability(t);
    return { active: a.active, reason: a.reason };
  }
  private async openStorefront(ctx: CallContext): Promise<{ t: LabTarget }> {
    const t = await this.target(this.scopeOf(ctx));
    const s = await this.storefront(ctx.siteId, t);
    if (!s.active) fail('BOOKING_INACTIVE', 'Online booking is not active for this laboratory', { reason: s.reason });
    return { t };
  }
  private subjectOf(ctx: CallContext): { kind: 'GUEST' | 'PASSPORT'; id: string } {
    if (ctx.actor.kind === 'DELEGATE') fail('DELEGATE_NOT_SUPPORTED', 'Booking on behalf of another person is not available on this site yet');
    const id = ctx.actor.subjectId;
    if (!id) return fail('ACTOR_REQUIRED', 'A guest session or a signed-in patient is required');
    return { kind: ctx.actor.kind === 'GUEST' ? 'GUEST' : 'PASSPORT', id: id! };
  }
  private guestSub(siteId: string, sessionId: string): string { return `${GUEST_PREFIX}${guestSessionHash(siteId, sessionId).slice(0, 32)}`; }
  private inTarget(t: LabTarget, labId: string): void { if (!t.labIds.includes(labId)) fail('NOT_FOUND', 'Not found'); }

  // ───────────── catalog ─────────────
  private presentTest(t: LabTarget, r: LabTestRow) {
    return {
      kind: 'TEST', ref: refOf({ kind: 'TEST', labId: r.labId, code: r.code }), code: r.code, name: text(r.name, r.nameAr), branchRef: refOf({ kind: 'BRANCH', labId: r.labId }), branchName: text(t.labNames[r.labId]?.en ?? null, t.labNames[r.labId]?.ar ?? null),
      priceMinor: r.priceMinor, currency: r.currency, sampleType: r.sampleType, homeCollection: r.homeCollection, turnaroundHours: r.turnaroundHours, preparation: text(r.preparation, r.preparationAr),
    };
  }
  async catalog(ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) {
    const t = await this.target(this.scopeOf(ctx));
    const cat = (q.category ?? 'tests').toLowerCase();
    if (!['tests', 'panels', 'branches'].includes(cat)) fail('CATEGORY_UNKNOWN', 'Unknown catalog category');
    const rows = await this.d.backend.tests(t, {});
    let items: Array<Record<string, unknown>> = [];
    if (cat === 'tests') items = searchTests(rows, q.search?.slice(0, 80)).map((r) => this.presentTest(t, r));
    else if (cat === 'panels') {
      for (const labId of t.labIds) for (const p of panelsAt(rows, labId)) {
        if (q.search && ![p.def.nameEn, p.def.nameAr, p.def.code, ...p.tests.map((x) => x.name)].some((x) => scoreTest({ labId, code: p.def.code, name: x, nameAr: null, priceMinor: 0, currency: 'EGP', sampleType: null, homeCollection: false, preparation: null, preparationAr: null, turnaroundHours: null }, q.search!.slice(0, 80)) > 0)) continue;
        items.push({ kind: 'PANEL', ref: refOf({ kind: 'PANEL', labId, code: p.def.code }), name: { en: p.def.nameEn, ar: p.def.nameAr }, branchRef: refOf({ kind: 'BRANCH', labId }), tests: p.tests.map((x) => ({ code: x.code, name: text(x.name, x.nameAr) })), priceMinor: p.tests.reduce((s, x) => s + x.priceMinor, 0), currency: p.tests[0]!.currency, homeCollection: p.tests.every((x) => x.homeCollection), approved: true });
      }
    } else {
      items = t.labIds.map((labId) => ({ kind: 'BRANCH', ref: refOf({ kind: 'BRANCH', labId }), name: text(t.labNames[labId]?.en ?? null, t.labNames[labId]?.ar ?? null), testCount: rows.filter((r) => r.labId === labId).length, homeCollection: rows.some((r) => r.labId === labId && r.homeCollection) }));
    }
    const off = Math.max(0, Number.parseInt(q.cursor ?? '0', 10) || 0);
    return { items: items.slice(off, off + PAGE_SIZE), nextCursor: off + PAGE_SIZE < items.length ? String(off + PAGE_SIZE) : null, booking: await this.storefront(ctx.siteId, t) };
  }

  async serviceDetail(ctx: CallContext, ref: string): Promise<Record<string, unknown> | null> {
    const r = parseRef(ref); if (!r) return null;
    const t = await this.target(this.scopeOf(ctx));
    if (r.kind === 'REQUEST' || !t.labIds.includes(r.labId)) return null;
    const rows = await this.d.backend.tests(t, { labId: r.labId });
    const storefront = await this.storefront(ctx.siteId, t);
    if (r.kind === 'TEST') { const row = rows.find((x) => x.code === r.code); return row ? { ...this.presentTest(t, row), booking: storefront } : null; }
    if (r.kind === 'PANEL') { const p = panelsAt(rows, r.labId).find((x) => x.def.code === r.code); return p ? { kind: 'PANEL', ref, name: { en: p.def.nameEn, ar: p.def.nameAr }, tests: p.tests.map((x) => this.presentTest(t, x)), priceMinor: p.tests.reduce((s, x) => s + x.priceMinor, 0), approved: true, booking: storefront } : null; }
    return { kind: 'BRANCH', ref, name: text(t.labNames[r.labId]?.en ?? null, t.labNames[r.labId]?.ar ?? null), homeCollection: rows.some((x) => x.homeCollection), booking: storefront };
  }

  // ───────────── what a service ref means ─────────────
  /** Resolves refs to ONE lab and a list of test codes. A request ref yields the staff-approved, mapped lines only. */
  private async codesOf(ctx: CallContext, t: LabTarget, refs: unknown[]): Promise<{ labId: string; codes: string[]; serviceRequestId: string | null; reviewedBy: 'STAFF' | 'LAB_PRICE_LIST'; rows: LabTestRow[] }> {
    const parsed = (refs ?? []).map(parseRef);
    if (!parsed.length || parsed.some((x) => !x)) return fail('REF_INVALID', 'Unknown service reference');
    const ps = parsed as Ref[];
    if (ps.length === 1 && ps[0]!.kind === 'REQUEST') {
      const req = await this.ownedRequest(ctx, (ps[0] as Extract<Ref, { kind: 'REQUEST' }>).requestId);
      if (!req) return fail('REQUEST_NOT_FOUND', 'Request not found');
      const r = (await this.expireRequest(req as ServiceRequestRecord)) as ServiceRequestRecord;
      if (r.state === 'REVOKED') fail('REQUEST_REVOKED', 'This request was withdrawn by the patient');
      if (r.state === 'DECLINED' || r.state === 'EXPIRED') fail('REQUEST_NOT_ACTIVE', 'This request can no longer be used', { state: r.state });
      if (r.state === 'ORDERED') fail('REQUEST_ALREADY_ORDERED', 'An order already exists for this request');
      if (r.state !== 'APPROVED') fail('REQUEST_NOT_REVIEWED', 'Staff are still reviewing this request', { state: r.state });
      this.inTarget(t, r.labId);
      const codes = [...new Set(r.lines.filter((l) => (l.status === 'MAPPED' || l.status === 'STAFF_MAPPED') && l.mappedCode).map((l) => l.mappedCode!))];
      if (!codes.length) fail('REQUEST_EMPTY', 'No approved test remains on this request');
      return { labId: r.labId, codes, serviceRequestId: r.requestId, reviewedBy: 'STAFF', rows: await this.d.backend.tests(t, { labId: r.labId }) };
    }
    const labs = new Set<string>(); const codes: string[] = [];
    let rows: LabTestRow[] = [];
    for (const x of ps) {
      if (x.kind === 'REQUEST' || x.kind === 'BRANCH' || x.kind === 'SLOT') return fail('REF_INVALID', 'Choose tests or a panel');
      this.inTarget(t, x.labId); labs.add(x.labId);
      if (!rows.length || rows[0]!.labId !== x.labId) rows = await this.d.backend.tests(t, { labId: x.labId });
      if (x.kind === 'TEST') { if (!rows.some((r) => r.code === x.code)) fail('TEST_NOT_AVAILABLE', 'A selected test is not offered here', { code: x.code }); codes.push(x.code); }
      else { const p = panelsAt(rows, x.labId).find((y) => y.def.code === x.code); if (!p) fail('PANEL_NOT_AVAILABLE', 'This panel is not offered here'); codes.push(...p!.def.members); }
    }
    if (labs.size !== 1) fail('MIXED_BRANCHES', 'All tests of one order must be at the same branch');
    const uniq = [...new Set(codes)];
    if (uniq.length > MAX_TESTS_PER_ORDER) fail('TOO_MANY_TESTS', `At most ${MAX_TESTS_PER_ORDER} tests per order`);
    return { labId: [...labs][0]!, codes: uniq, serviceRequestId: null, reviewedBy: 'LAB_PRICE_LIST', rows: await this.d.backend.tests(t, { labId: [...labs][0]! }) };
  }

  // ───────────── availability ─────────────
  async resources(ctx: CallContext, q: { serviceRef: string; from: string; to: string; collectionType?: string }) {
    const { t } = await this.openStorefront(ctx);
    const type: CollectionType = q.collectionType === 'HOME' ? 'HOME' : 'WALK_IN';
    const w = normaliseWindow(q.from, q.to, this.d.now());
    if (!w.ok) return fail(w.code, 'Invalid time window');
    const win = w as { ok: true; from: Date; to: Date };
    const sel = await this.codesOf(ctx, t, [q.serviceRef]);
    const offered = type === 'WALK_IN' || sel.codes.every((c) => sel.rows.find((r) => r.code === c)?.homeCollection);
    if (!offered) return { options: [], emptyReason: 'NO_AVAILABILITY' as const, homeOffered: false };
    const slots = usableSlots(await this.d.backend.slots(t, { labId: sel.labId, collectionType: type, from: win.from, to: win.to, codes: sel.codes }), this.d.now(), this.d.leadMinutes).slice(0, 50);
    return {
      options: slots.map((s) => ({ resourceRef: refOf({ kind: 'SLOT', labId: sel.labId, collectionType: type, startsAt: s.startsAt, endsAt: s.endsAt }), startsAt: s.startsAt, endsAt: s.endsAt, collectionType: type, branchRef: refOf({ kind: 'BRANCH', labId: sel.labId }) })),
      emptyReason: slots.length ? ('NONE' as const) : ('NO_AVAILABILITY' as const), homeOffered: true,
    };
  }

  // ───────────── quote ─────────────
  async quote(ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string; address?: HomeAddress }): Promise<Quote & Record<string, unknown>> {
    const { t } = await this.openStorefront(ctx);
    const subj = this.subjectOf(ctx);
    const slot = parseRef(input.resourceRef);
    if (!slot || slot.kind !== 'SLOT') return fail('SLOT_REQUIRED', 'Choose a collection time first');
    const s = slot as Extract<Ref, { kind: 'SLOT' }>;
    const sel = await this.codesOf(ctx, t, input.serviceRefs);
    if (s.labId !== sel.labId) fail('SERVICE_SLOT_MISMATCH', 'The time does not belong to that branch');
    if (Date.parse(s.startsAt) < this.d.now().getTime() + this.d.leadMinutes * 60_000) fail('SLOT_TOO_SOON', 'That time is no longer bookable');
    const offered = await this.d.backend.slots(t, { labId: s.labId, collectionType: s.collectionType, from: new Date(Date.parse(s.startsAt) - 60_000), to: new Date(Date.parse(s.startsAt) + 60_000), codes: sel.codes });
    if (!offered.some((x) => x.startsAt === s.startsAt && x.endsAt === s.endsAt)) fail('SLOT_UNAVAILABLE', 'That time was just taken');
    let addr: HomeAddress | undefined;
    if (s.collectionType === 'HOME') {
      addr = input.address;
      const dec = decideHome(addr, sel.codes.every((c) => sel.rows.find((r) => r.code === c)?.homeCollection), await this.d.backend.homeCoverage(t, s.labId));
      if (!dec.ok) fail((dec as { code: string }).code, 'Home collection is not available for this address');
    }
    const lab = await this.d.backend.quote(t, { labId: s.labId, codes: sel.codes, collectionType: s.collectionType });
    const priced = priceFromLab(lab, sel.codes, s.collectionType, lab.currency);
    if ('error' in priced) return fail('TEST_NOT_AVAILABLE', 'A selected test is not offered by this laboratory', { missing: priced.missing });
    const now = this.d.now();
    const q: StoredQuote = {
      quoteId: this.d.newId('lsq'), siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, actorKey: actorKeyOf(subj.kind, subj.id), labId: s.labId, codes: sel.codes, collectionType: s.collectionType,
      slotStartsAt: s.startsAt, slotEndsAt: s.endsAt, addressHash: addressHash(addr), serviceRequestId: sel.serviceRequestId, reviewedBy: sel.reviewedBy,
      lines: priced.lines, subtotalMinor: priced.subtotalMinor, collectionFeeMinor: priced.collectionFeeMinor, totalMinor: priced.totalMinor, currency: priced.currency,
      validUntil: iso(new Date(Math.min(now.getTime() + QUOTE_TTL_MS, Date.parse(s.startsAt)))), createdAt: iso(now),
    };
    await this.d.store.saveQuote(q);
    const prep = [...new Set(sel.codes.flatMap((c) => { const r = sel.rows.find((x) => x.code === c); return r?.preparation ? [r.preparation] : []; }))];
    const hours = sel.codes.map((c) => sel.rows.find((x) => x.code === c)?.turnaroundHours ?? null);
    return {
      quoteId: q.quoteId, total: { amountMinor: q.totalMinor, currency: q.currency }, mandatoryFees: q.collectionFeeMinor > 0 ? [{ code: 'HOME_COLLECTION', amount: { amountMinor: q.collectionFeeMinor, currency: q.currency } }] : [],
      durationMinutes: null, validUntil: q.validUntil, estimate: false, cancellationTerms: 'Cancel any time before the specimen is collected for a full refund. After collection the order cannot be cancelled.',
      reviewedBy: q.reviewedBy, lines: q.lines, subtotal: { amountMinor: q.subtotalMinor, currency: q.currency }, collection: { type: q.collectionType, startsAt: q.slotStartsAt, endsAt: q.slotEndsAt, branchRef: refOf({ kind: 'BRANCH', labId: q.labId }) },
      preparation: prep, estimatedTurnaroundHours: hours.every((h) => h !== null) && hours.length ? Math.max(...(hours as number[])) : null, payment: { required: true, state: 'AFTER_REQUEST' },
    };
  }
  private async loadQuote(ctx: CallContext, quoteId: unknown): Promise<StoredQuote> {
    const subj = this.subjectOf(ctx);
    const q = typeof quoteId === 'string' ? await this.d.store.getQuote(quoteId) : null;
    if (!q || q.siteId !== ctx.siteId || q.organizationId !== ctx.organizationId || q.branchId !== ctx.branchId || q.actorKey !== actorKeyOf(subj.kind, subj.id)) return fail('QUOTE_NOT_FOUND', 'Quote not found');
    if (Date.parse(q.validUntil) <= this.d.now().getTime()) fail('QUOTE_EXPIRED', 'The price quote expired; request a new one');
    return q;
  }

  // ───────────── request: an order, or a service request to be reviewed ─────────────
  private orderAck(r: LabSiteOrderRecord): RequestAck { return { requestId: r.orderId, correlationId: r.correlationId, state: r.journey.request === 'CONFIRMED' ? 'CONFIRMED' : 'RECEIVED', expectedResponse: null, paymentRequired: r.journey.payment === 'PENDING', reservationExpiresAt: null }; }
  private requestAck(r: ServiceRequestRecord): RequestAck { return { requestId: r.requestId, correlationId: r.correlationId, state: r.state === 'RECEIVED' ? 'RECEIVED' : 'UNDER_REVIEW', expectedResponse: 'A laboratory staff member reviews every shared request before a price is shown', paymentRequired: false, reservationExpiresAt: null }; }

  async request(ctx: CallContext, input: { quoteId?: string; contact?: Record<string, string>; payload?: Record<string, unknown> }): Promise<RequestAck> {
    const sr = input.payload?.serviceRequest;
    if (sr && typeof sr === 'object') return this.submitServiceRequest(ctx, input, sr as Record<string, unknown>);
    return this.placeOrder(ctx, input as { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> });
  }

  private async placeOrder(ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }): Promise<RequestAck> {
    const key = ctx.idempotencyKey ?? fail('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key required');
    const prior = await this.d.store.findOrderByKey(ctx.siteId, key as string);
    if (prior) { if (prior.quoteId !== input.quoteId) fail('IDEMPOTENCY_MISMATCH', 'Key reused with a different quote'); return this.orderAck(prior); }
    const { t } = await this.openStorefront(ctx);
    const subj = this.subjectOf(ctx);
    const quote = await this.loadQuote(ctx, input.quoteId);
    if (input.payload?.consent !== true) fail('CONSENT_REQUIRED', 'Consent to order through Kiorly is required');
    this.inTarget(t, quote.labId);
    // Everything is decided again now: the request is still authorised, the time is still offered, the address is the one quoted and the lab's price is unchanged.
    let labOrderId: string | null = null;
    if (quote.serviceRequestId) {
      const sr = await this.ownedRequest(ctx, quote.serviceRequestId);
      if (!sr) return fail('REQUEST_NOT_FOUND', 'Request not found');
      const r = (await this.expireRequest(sr as ServiceRequestRecord)) as ServiceRequestRecord;
      if (r.state === 'REVOKED') fail('REQUEST_REVOKED', 'This request was withdrawn by the patient');
      if (r.state === 'ORDERED') { const ex = await this.orderOfRequest(r); if (ex) return this.orderAck(ex); fail('REQUEST_ALREADY_ORDERED', 'An order already exists for this request'); }
      if (r.state !== 'APPROVED') fail('REQUEST_NOT_ACTIVE', 'This request can no longer be ordered', { state: r.state });
      labOrderId = r.labOrderId;
    }
    const reuse = await this.d.store.findOrderByQuote(quote.quoteId);
    if (reuse) return this.orderAck(reuse);
    const offered = await this.d.backend.slots(t, { labId: quote.labId, collectionType: quote.collectionType, from: new Date(Date.parse(quote.slotStartsAt) - 60_000), to: new Date(Date.parse(quote.slotStartsAt) + 60_000), codes: quote.codes });
    if (!offered.some((x) => x.startsAt === quote.slotStartsAt && x.endsAt === quote.slotEndsAt)) fail('SLOT_UNAVAILABLE', 'That time was just taken', { alternatives: usableSlots(await this.d.backend.slots(t, { labId: quote.labId, collectionType: quote.collectionType, from: this.d.now(), to: new Date(this.d.now().getTime() + 7 * 86_400_000), codes: quote.codes }), this.d.now(), this.d.leadMinutes).slice(0, 3) });
    const addr = quote.collectionType === 'HOME' ? (input.payload?.address as HomeAddress | undefined) : undefined;
    if (quote.collectionType === 'HOME') {
      if (addressHash(addr) !== quote.addressHash) fail('ADDRESS_CHANGED', 'The address differs from the one quoted; request a new quote');
      const dec = decideHome(addr, true, await this.d.backend.homeCoverage(t, quote.labId));
      if (!dec.ok) fail((dec as { code: string }).code, 'Home collection is not available for this address');
    }
    const lab = await this.d.backend.quote(t, { labId: quote.labId, codes: quote.codes, collectionType: quote.collectionType });
    const priced = priceFromLab(lab, quote.codes, quote.collectionType, lab.currency);
    if ('error' in priced || priced.totalMinor !== quote.totalMinor) fail('QUOTE_STALE', 'The price changed; request a new quote', 'error' in priced ? { missing: priced.missing } : { total: { amountMinor: priced.totalMinor, currency: priced.currency } });

    let sub: string; let contactPhoneHash: string | null = null; let guestHash: string | null = null; let contactPhone: string | null = null;
    if (subj.kind === 'GUEST') {
      const c = validContact(input.contact);
      if (!c.ok) return fail(c.code, 'Name and a valid phone number are required');
      const ok = c as { ok: true; name: string; phone: string };
      sub = this.guestSub(ctx.siteId, subj.id); guestHash = guestSessionHash(ctx.siteId, subj.id); contactPhoneHash = phoneHash(ctx.siteId, ok.phone); contactPhone = ok.phone;
      await this.d.backend.ensureGuest({ sub, contact: { name: ok.name, phone: ok.phone }, locale: ctx.locale });
    } else sub = subj.id;

    const rebookOf = typeof input.payload?.rebookOf === 'string' ? input.payload.rebookOf : null;
    if (rebookOf) await this.assertRebook(ctx, rebookOf);
    const snap = await this.d.backend.book({ sub, t, labId: quote.labId, codes: quote.codes, collectionType: quote.collectionType, slot: { startsAt: quote.slotStartsAt, endsAt: quote.slotEndsAt }, ...(addr ? { address: addr } : {}), labOrderId, contactPhone });
    const now = this.d.now(); const orderId = this.d.newId('lso');
    const rec: LabSiteOrderRecord = {
      orderId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, correlationId: ctx.correlationId, requestKey: key as string, quoteId: quote.quoteId, bookingId: snap.bookingId, labId: quote.labId,
      serviceRequestId: quote.serviceRequestId, rebookOf, ownerSub: sub, ownerKind: subj.kind, guestSessionHash: guestHash, contactPhoneHash,
      journey: newJourney({ journeyId: orderId, correlationId: ctx.correlationId, siteId: ctx.siteId, product: LAB_PRODUCT, paymentRequired: snap.status === 'PENDING_PAYMENT' }),
      commercialSource: snap.origin, labStatus: null, specimen: { rejections: 0, recollectionPending: false, lastReason: null }, hadRelease: false, seenEvents: [], claimedAt: null, version: 1, createdAt: iso(now), updatedAt: iso(now),
    };
    const saved = await this.d.store.createOrder(rec);
    if (!saved.created) {
      // Another submission won (same key, same quote or same authorised request): the booking this call just made is closed again and the winner's answer is returned.
      await this.d.backend.cancel(sub, snap.bookingId).catch(() => undefined);
      return this.orderAck(saved.record);
    }
    if (quote.serviceRequestId) await this.markOrdered(quote.serviceRequestId);
    return this.orderAck(saved.record);
  }
  private async orderOfRequest(r: ServiceRequestRecord): Promise<LabSiteOrderRecord | null> {
    return (await this.d.store.listOrdersByOwner(r.siteId, r.ownerSub)).find((o) => o.serviceRequestId === r.requestId && !TERMINAL.includes(o.journey.request)) ?? null;
  }
  private async markOrdered(requestId: string): Promise<void> {
    for (let i = 0; i < 3; i++) {
      const cur = await this.d.store.getRequestById(requestId);
      if (!cur || cur.state !== 'APPROVED') return;
      try { await this.d.store.updateRequest(cur.requestId, cur.version, { state: 'ORDERED' }); return; } catch (e) { if (!(e instanceof LabStoreConflict)) throw e; }
    }
  }
  /** A new order may replace an old one only when the old one can never be collected: missed, cancelled, declined or expired. */
  private async assertRebook(ctx: CallContext, oldOrderId: string): Promise<void> {
    const old = await this.ownedOrder(ctx, oldOrderId);
    if (!old) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const cur = await this.refresh(old as LabSiteOrderRecord);
    const missed = isMissedVisit({ status: cur.snap.status, slotEndsAt: cur.snap.slotEndsAt, labStatus: cur.rec.labStatus }, this.d.now());
    if (!TERMINAL.includes(cur.rec.journey.request) && !missed) fail('REBOOK_NOT_ALLOWED', 'The earlier order is still active', { request: cur.rec.journey.request });
  }

  // ───────────── service request: upload or Passport import, then staff review ─────────────
  private async submitServiceRequest(ctx: CallContext, input: { contact?: Record<string, string> }, sr: Record<string, unknown>): Promise<RequestAck> {
    const key = ctx.idempotencyKey ?? fail('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key required');
    const store = this.d.store;
    const dupe = await store.findRequestByKey(ctx.siteId, key as string);
    if (dupe) return this.requestAck(dupe);
    const { t } = await this.openStorefront(ctx);
    const subj = this.subjectOf(ctx);
    if (sr.consent !== true) fail('CONSENT_REQUIRED', 'Consent to share this request with the laboratory is required');
    const channel = sr.channel === 'PASSPORT_IMPORT' ? 'PASSPORT_IMPORT' : sr.channel === 'UPLOAD' ? 'UPLOAD' : fail('CHANNEL_INVALID', 'Choose upload or Passport import');
    let labId: string;
    const labRef = parseRef(sr.branchRef);
    if (labRef && labRef.kind === 'BRANCH') { this.inTarget(t, labRef.labId); labId = labRef.labId; }
    else if (t.labIds.length === 1) labId = t.labIds[0]!;
    else return fail('BRANCH_REQUIRED', 'Choose the branch that should receive the request');
    let sub: string; let guestHash: string | null = null;
    if (subj.kind === 'GUEST') {
      if (channel === 'PASSPORT_IMPORT') fail('PASSPORT_REQUIRED', 'Sign in with Kiorly Passport to import a request');
      const c = validContact(input.contact);
      if (!c.ok) return fail(c.code, 'Name and a valid phone number are required');
      const ok = c as { ok: true; name: string; phone: string };
      sub = this.guestSub(ctx.siteId, subj.id); guestHash = guestSessionHash(ctx.siteId, subj.id);
      await this.d.backend.ensureGuest({ sub, contact: { name: ok.name, phone: ok.phone }, locale: ctx.locale });
    } else sub = subj.id;

    let original; let sourceLines: Array<{ code: string | null; name: string | null }> = []; let labOrderId: string | null = null; let referrer: string | null = null; let sourceRef: string;
    if (channel === 'UPLOAD') {
      const doc = sr.document as { fileName?: unknown; mimeType?: unknown; contentBase64?: unknown; title?: unknown } | undefined;
      if (!doc || typeof doc.fileName !== 'string' || typeof doc.mimeType !== 'string' || typeof doc.contentBase64 !== 'string') return fail('DOCUMENT_REQUIRED', 'Attach the request document');
      original = await this.d.backend.storeOriginal(sub, { fileName: doc.fileName, mimeType: doc.mimeType, contentBase64: doc.contentBase64, ...(typeof doc.title === 'string' ? { title: doc.title } : {}) });
      sourceRef = original.recordId;
    } else {
      const src = typeof sr.recordId === 'string' ? await this.d.backend.importable(sub, sr.recordId) : null;
      if (!src) return fail('SOURCE_NOT_FOUND', 'That record was not found in your Passport');
      const s = src as NonNullable<typeof src>;
      if (s.orderStatus && s.orderStatus !== 'ISSUED') fail('SOURCE_NOT_ACTIVE', 'That lab order is no longer active', { status: s.orderStatus });
      original = s.original; sourceLines = s.tests; labOrderId = s.labOrderId; referrer = s.referrerClinicId; sourceRef = s.original.recordId;
    }
    // Lines: the patient chooses what to share. A Passport order with its own list can be shared in part; a plain upload is shared as the patient types or confirms its lines.
    const rows = await this.d.backend.tests(t, { labId });
    let given: Array<{ text: string | null; code: string | null }> = [];
    let withheld = 0;
    if (Array.isArray(sr.lines)) given = (sr.lines as Array<{ text?: unknown; code?: unknown }>).slice(0, 60).map((l) => ({ text: typeof l.text === 'string' ? l.text.slice(0, 160) : null, code: typeof l.code === 'string' ? l.code.slice(0, 40) : null }));
    if (channel === 'PASSPORT_IMPORT' && sourceLines.length) {
      const picked = Array.isArray(sr.selectedIndexes) ? new Set((sr.selectedIndexes as unknown[]).filter((x): x is number => Number.isInteger(x))) : new Set(sourceLines.map((_, i) => i));
      given = sourceLines.map((l, i) => ({ l, i })).filter((x) => picked.has(x.i)).map((x) => ({ text: x.l.name, code: x.l.code }));
      withheld = sourceLines.length - given.length;
    }
    if (!given.length) fail('NOTHING_SHARED', 'Share at least one line of the request');
    if (given.length > 60) fail('TOO_MANY_LINES', 'Too many lines');
    const now = this.d.now();
    const lines: RequestLine[] = given.map((g, i) => {
      const m = mapLine({ ...(g.text ? { text: g.text } : {}), ...(g.code ? { code: g.code } : {}) }, rows);
      return m.status === 'MAPPED'
        ? { lineId: `l${i + 1}`, text: g.text, code: g.code, status: 'MAPPED', mappedCode: m.code, basis: m.basis, reason: null, candidates: [], decidedBy: null, decidedAt: null }
        : { lineId: `l${i + 1}`, text: g.text, code: g.code, status: 'NEEDS_STAFF', mappedCode: null, basis: null, reason: m.reason, candidates: m.candidates, decidedBy: null, decidedAt: null };
    });
    const rec: ServiceRequestRecord = {
      requestId: this.d.newId('lsr'), siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, labId, correlationId: ctx.correlationId, requestKey: key as string, ownerSub: sub, ownerKind: subj.kind, guestSessionHash: guestHash,
      source: { channel, sourceRef, importedAt: iso(now) }, original, labOrderId, referrerClinicId: referrer, lines, withheldCount: withheld,
      state: lines.some((l) => l.status === 'NEEDS_STAFF') ? 'NEEDS_STAFF' : 'RECEIVED', reviewedBy: null, reviewedAt: null, revokedAt: null, expiresAt: iso(new Date(now.getTime() + REQUEST_TTL_DAYS * 86_400_000)), version: 1, createdAt: iso(now), updatedAt: iso(now),
    };
    const saved = await store.createRequest(rec);
    return this.requestAck(saved.record);
  }

  /** Staff side. Callers (the lab's Business worklist) enforce the staff role; this checks scope and records who decided. A reviewer never reaches a revoked or foreign request. */
  private async staffRequest(s: StaffScope, requestId: string): Promise<ServiceRequestRecord> {
    const r = await this.d.store.getRequest(s.siteId, requestId);
    if (!r || r.siteId !== s.siteId || r.organizationId !== s.organizationId || r.branchId !== s.branchId) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const cur = await this.expireRequest(r);
    if (cur.state === 'REVOKED') fail('REQUEST_REVOKED', 'This request was withdrawn by the patient');
    return cur;
  }
  async reviewQueue(s: StaffScope): Promise<Array<{ requestId: string; state: string; labId: string; lines: RequestLine[]; original: { kind: string; sha256: string | null; mimeType: string | null; recordId: string }; source: ServiceRequestRecord['source']; withheldCount: number; createdAt: string }>> {
    const rows = await this.d.store.listRequestsByState(s.siteId, ['RECEIVED', 'NEEDS_STAFF', 'APPROVED'], 200);
    return rows.filter((r) => r.organizationId === s.organizationId && r.branchId === s.branchId && r.state !== 'REVOKED' && Date.parse(r.expiresAt) > this.d.now().getTime())
      .map((r) => ({ requestId: r.requestId, state: r.state, labId: r.labId, lines: r.lines, original: { kind: r.original.kind, sha256: r.original.sha256, mimeType: r.original.mimeType, recordId: r.original.recordId }, source: r.source, withheldCount: r.withheldCount, createdAt: r.createdAt }));
  }
  async resolveLine(s: StaffScope, i: { requestId: string; lineId: string; decision: LineDecision }): Promise<ServiceRequestRecord> {
    const r = await this.staffRequest(s, i.requestId);
    if (!OPEN_REQUEST.includes(r.state)) fail('REQUEST_NOT_ACTIVE', 'This request can no longer be changed', { state: r.state });
    const line = r.lines.find((l) => l.lineId === i.lineId); if (!line) return fail('LINE_NOT_FOUND', 'Line not found');
    const at = iso(this.d.now());
    let next: RequestLine;
    if (i.decision.kind === 'MAP') {
      const t = await this.target(s);
      const code = i.decision.code;
      if (!(await this.d.backend.tests(t, { labId: r.labId })).some((x) => x.code === code)) fail('CODE_NOT_OFFERED', 'That test is not offered by this branch');
      next = { ...line, status: 'STAFF_MAPPED', mappedCode: code, basis: 'STAFF', decidedBy: s.reviewerSub, decidedAt: at };
    } else next = { ...line, status: 'STAFF_DECLINED', mappedCode: null, basis: null, decidedBy: s.reviewerSub, decidedAt: at };
    const lines = r.lines.map((l) => (l.lineId === line.lineId ? next : l));
    // any change after an approval sends the request back to review: an approval covers exactly the lines it saw
    const state = lines.some((l) => l.status === 'NEEDS_STAFF') ? 'NEEDS_STAFF' : 'RECEIVED';
    return this.d.store.updateRequest(r.requestId, r.version, { lines, state, reviewedBy: null, reviewedAt: null });
  }
  async approveRequest(s: StaffScope, i: { requestId: string }): Promise<ServiceRequestRecord> {
    const r = await this.staffRequest(s, i.requestId);
    if (r.state === 'APPROVED') return r;
    if (!['RECEIVED', 'NEEDS_STAFF'].includes(r.state)) fail('REQUEST_NOT_ACTIVE', 'This request can no longer be approved', { state: r.state });
    if (r.lines.some((l) => l.status === 'NEEDS_STAFF')) fail('LINES_UNRESOLVED', 'Resolve every line before approving');
    if (!r.lines.some((l) => l.mappedCode)) fail('REQUEST_EMPTY', 'No test remains on this request');
    return this.d.store.updateRequest(r.requestId, r.version, { state: 'APPROVED', reviewedBy: s.reviewerSub, reviewedAt: iso(this.d.now()) });
  }
  async declineRequest(s: StaffScope, i: { requestId: string }): Promise<ServiceRequestRecord> {
    const r = await this.staffRequest(s, i.requestId);
    if (!OPEN_REQUEST.includes(r.state)) fail('REQUEST_NOT_ACTIVE', 'This request can no longer be declined', { state: r.state });
    return this.d.store.updateRequest(r.requestId, r.version, { state: 'DECLINED', reviewedBy: s.reviewerSub, reviewedAt: iso(this.d.now()) });
  }
  private async expireRequest(r: ServiceRequestRecord): Promise<ServiceRequestRecord> {
    if (!OPEN_REQUEST.includes(r.state) || Date.parse(r.expiresAt) > this.d.now().getTime()) return r;
    return this.d.store.updateRequest(r.requestId, r.version, { state: 'EXPIRED' }).catch(async (e) => { if (e instanceof LabStoreConflict) return (await this.d.store.getRequest(r.siteId, r.requestId)) ?? r; throw e; });
  }

  // ───────────── ownership ─────────────
  private ownsRecord(ctx: CallContext, r: { siteId: string; organizationId: string; branchId: string | null; ownerKind: 'GUEST' | 'PASSPORT'; ownerSub: string; guestSessionHash: string | null; claimedAt?: string | null }): boolean {
    if (r.siteId !== ctx.siteId || r.organizationId !== ctx.organizationId || r.branchId !== ctx.branchId) return false;
    const id = ctx.actor.subjectId; if (!id) return false;
    if (ctx.actor.kind === 'GUEST') return r.ownerKind === 'GUEST' && !r.claimedAt && r.guestSessionHash === guestSessionHash(ctx.siteId, id);
    if (ctx.actor.kind === 'DELEGATE') return false;
    return r.ownerKind === 'PASSPORT' && r.ownerSub === id;
  }
  /** Returns the record only to its owner. Everything else (unknown, other site, other patient, another guest session) is the same null. */
  async ownedOrder(ctx: CallContext, orderId: string): Promise<LabSiteOrderRecord | null> {
    if (typeof orderId !== 'string' || orderId.length > 80) return null;
    const r = await this.d.store.getOrder(ctx.siteId, orderId);
    return r && this.ownsRecord(ctx, r) ? r : null;
  }
  async ownedRequest(ctx: CallContext, requestId: string): Promise<ServiceRequestRecord | null> {
    if (typeof requestId !== 'string' || requestId.length > 80) return null;
    const r = await this.d.store.getRequest(ctx.siteId, requestId);
    return r && this.ownsRecord(ctx, { ...r, claimedAt: null }) ? r : null;
  }

  // ───────────── refresh: the lab system is the authority ─────────────
  async refresh(rec: LabSiteOrderRecord, known?: LabBookingSnapshot): Promise<{ rec: LabSiteOrderRecord; snap: LabBookingSnapshot; reports: ReturnType<typeof releaseView>; raw: { hadAuthorised: boolean } }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snap = known && attempt === 0 ? known : await this.d.backend.snapshot(rec.bookingId);
      if (!snap) return fail('BOOKING_MISSING', 'The order is not available');
      const s = snap as LabBookingSnapshot;
      const reports = ['COLLECTED', 'RESULT_RELEASED', 'SUBMITTED'].includes(s.status) ? await this.d.backend.reports(rec.ownerSub, s) : [];
      const rv = releaseView(reports);
      const hadRelease = rec.hadRelease || !!rv.current;
      const now = this.d.now();
      const targets = deriveAxes({ status: s.status, paymentStatus: s.payment.status, slotEndsAt: s.slotEndsAt, collectionType: s.collectionType, rejectionReason: s.rejectionReason, hasAuthorisedRelease: !!rv.current, hadRelease, labStatus: rec.labStatus, specimen: rec.specimen }, now);
      const sync = syncJourney(rec.journey, targets, iso(now), `${s.status}:${s.payment.status}:${rec.labStatus}:${rec.specimen.rejections}${rec.specimen.recollectionPending ? 'r' : ''}:${rv.current?.version ?? 0}:${rv.withdrawn.length}:${targets.fulfillment}`);
      if (!sync.changed && hadRelease === rec.hadRelease) return { rec, snap: s, reports: rv, raw: { hadAuthorised: !!rv.current } };
      try {
        const next = await this.d.store.updateOrder(rec.orderId, rec.version, { journey: sync.state, hadRelease });
        return { rec: next, snap: s, reports: rv, raw: { hadAuthorised: !!rv.current } };
      } catch (e) {
        if (!(e instanceof LabStoreConflict)) throw e;
        const fresh = await this.d.store.getOrder(rec.siteId, rec.orderId); if (!fresh) throw e;
        rec = fresh; known = undefined;
      }
    }
    return fail('CONCURRENT_UPDATE', 'The order changed while it was being read; try again');
  }

  /** Lab events (status from the lab's own order, specimen rejection, recollection). Idempotent per event id, ignores late or impossible events, never moves a released order back. */
  async applyLabEvent(ev: LabSiteEvent): Promise<'APPLIED' | 'DUPLICATE' | 'STALE' | 'UNKNOWN_ORDER'> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const rec = await this.d.store.findOrderByBooking(ev.bookingId);
      if (!rec) return 'UNKNOWN_ORDER';
      if (rec.seenEvents.includes(ev.eventId)) return 'DUPLICATE';
      const seen = [...rec.seenEvents, ev.eventId].slice(-100);
      const released = (LAB_STAGE[rec.labStatus ?? ''] ?? 0) >= 4;
      let patch: Partial<LabSiteOrderRecord> | null = null;
      if (ev.type === 'STATUS') {
        const next = LAB_STAGE[ev.nextStatus];
        if (next !== undefined && next > (LAB_STAGE[rec.labStatus ?? ''] ?? -1)) patch = { labStatus: ev.nextStatus, ...(next >= 3 ? { specimen: { ...rec.specimen, recollectionPending: false } } : {}) };
      } else if (ev.type === 'SPECIMEN_REJECTED') {
        if (!released && (LAB_STAGE[rec.labStatus ?? ''] ?? 0) < 3) patch = { specimen: { rejections: rec.specimen.rejections + 1, recollectionPending: true, lastReason: (REJECTION_CODES as readonly string[]).includes(ev.reasonCode) ? ev.reasonCode : 'OTHER' } };
      } else if (rec.specimen.recollectionPending) patch = { specimen: { ...rec.specimen, recollectionPending: false }, labStatus: rec.labStatus && (LAB_STAGE[rec.labStatus] ?? 0) >= 1 ? rec.labStatus : 'COLLECTED' };
      try {
        const next = await this.d.store.updateOrder(rec.orderId, rec.version, { ...(patch ?? {}), seenEvents: seen });
        await this.refresh(next).catch(() => undefined);
        return patch ? 'APPLIED' : 'STALE';
      } catch (e) { if (!(e instanceof LabStoreConflict)) throw e; }
    }
    return 'STALE';
  }

  // ───────────── status, cancel ─────────────
  async status(ctx: CallContext, id: string): Promise<(StatusView & Record<string, unknown>) | null> {
    if (typeof id === 'string' && id.startsWith('lsr_')) { const r = await this.ownedRequest(ctx, id); return r ? this.requestView(await this.expireRequest(r)) : null; }
    const rec = await this.ownedOrder(ctx, id); if (!rec) return null;
    const cur = await this.refresh(rec);
    return this.orderView(ctx, cur);
  }
  private requestView(r: ServiceRequestRecord): StatusView & Record<string, unknown> {
    const reqAxis = { RECEIVED: 'RECEIVED', NEEDS_STAFF: 'UNDER_REVIEW', APPROVED: 'UNDER_REVIEW', ORDERED: 'UNDER_REVIEW', DECLINED: 'DECLINED', REVOKED: 'CANCELLED', EXPIRED: 'EXPIRED' }[r.state];
    const revoked = r.state === 'REVOKED';
    return {
      requestId: r.requestId, request: reqAxis, payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED', updatedAt: r.updatedAt,
      serviceRequest: { state: r.state, source: r.source, original: { kind: r.original.kind, sha256: r.original.sha256, mimeType: r.original.mimeType }, withheldCount: r.withheldCount, reviewed: !!r.reviewedBy, staffAccess: !revoked },
      lines: r.lines.map((l) => ({ lineId: l.lineId, text: revoked ? null : l.text, status: l.status, mappedCode: l.mappedCode, reason: l.reason })),
      actions: revoked ? [] : OPEN_REQUEST.includes(r.state) ? [r.state === 'APPROVED' ? 'GET_QUOTE' : 'WAIT_FOR_REVIEW', 'REVOKE'] : [],
      outstandingTasks: r.state === 'NEEDS_STAFF' || r.state === 'RECEIVED' ? ['AWAIT_STAFF_REVIEW'] : r.state === 'APPROVED' ? ['CHOOSE_COLLECTION_TIME'] : [],
    };
  }
  private async orderView(ctx: CallContext, cur: Awaited<ReturnType<LabSiteService['refresh']>>): Promise<StatusView & Record<string, unknown>> {
    const { rec, snap, reports } = cur; const j = rec.journey; const now = this.d.now();
    const missed = isMissedVisit({ status: snap.status, slotEndsAt: snap.slotEndsAt, labStatus: rec.labStatus }, now);
    let prep: string[] = []; let hours: number | null = null;
    try {
      const t = await this.target({ siteId: rec.siteId, organizationId: rec.organizationId, branchId: rec.branchId });
      const rows = (await this.d.backend.tests(t, { labId: rec.labId })).filter((r) => snap.tests.some((x) => x.code === r.code));
      prep = [...new Set(rows.flatMap((r) => (r.preparation ? [r.preparation] : [])))];
      const hs = rows.map((r) => r.turnaroundHours); hours = hs.length && hs.every((x) => x !== null) ? Math.max(...(hs as number[])) : null;
    } catch { /* presentation only */ }
    const stage = Math.max(LAB_STAGE[rec.labStatus ?? ''] ?? 0, snap.status === 'COLLECTED' ? 1 : 0, reports.current ? 4 : 0);
    const specimen = rec.specimen.recollectionPending ? 'REJECTED_RECOLLECTION_REQUIRED' : stage >= 2 ? 'RECEIVED_BY_LAB' : stage === 1 ? (snap.collectionType === 'HOME' ? 'IN_TRANSIT' : 'COLLECTED') : missed ? 'MISSED' : 'AWAITING_COLLECTION';
    const resultState = reports.current ? 'RELEASED' : j.release === 'WITHDRAWN' ? 'WITHDRAWN' : stage >= 1 && !TERMINAL.includes(j.request) ? 'PENDING' : 'NOT_READY';
    const ref = await this.d.backend.referrer(snap).catch(() => ({ applies: false, clinicId: null }));
    const serviceRequest = rec.serviceRequestId ? await this.d.store.getRequest(rec.siteId, rec.serviceRequestId) : null;
    const actions = [...(snap.status === 'PENDING_PAYMENT' ? ['PAY'] : []), ...(['PENDING_PAYMENT', 'PAID', 'SUBMITTED'].includes(snap.status) && stage < 1 ? ['CANCEL'] : []), ...(TERMINAL.includes(j.request) || missed ? ['REBOOK'] : [])];
    return {
      requestId: rec.orderId, request: j.request, payment: j.payment, fulfillment: j.fulfillment, release: j.release, updatedAt: rec.updatedAt,
      correlationId: rec.correlationId, bookingStatus: snap.status, branchRef: refOf({ kind: 'BRANCH', labId: rec.labId }), tests: snap.tests.map((x) => ({ code: x.code, name: x.name, priceMinor: x.priceMinor })),
      totals: { subtotalMinor: snap.subtotalMinor, collectionFeeMinor: snap.collectionFeeMinor, totalMinor: snap.totalMinor, currency: snap.currency },
      collection: { type: snap.collectionType, startsAt: snap.slotStartsAt, endsAt: snap.slotEndsAt, missed }, specimen: { state: specimen, rejections: rec.specimen.rejections, reasonCode: rec.specimen.recollectionPending ? rec.specimen.lastReason : null },
      preparation: prep, estimatedTurnaroundHours: hours,
      result: { state: resultState, current: reports.current, supersededVersions: reports.superseded, withdrawnVersions: reports.withdrawn, corrected: reports.corrected },
      referrer: { applies: ref.applies, returned: ref.applies && !!reports.current, note: ref.applies ? 'Released results also go back to the ordering clinician through the platform relay' : null },
      source: { channel: 'DIRECT', commercialSource: rec.commercialSource }, serviceRequestId: rec.serviceRequestId, serviceRequestState: serviceRequest?.state ?? null, rebookOf: rec.rebookOf, rejectionReason: snap.rejectionReason,
      actions, outstandingTasks: outstandingTasks({ request: j.request, payment: j.payment, fulfillment: j.fulfillment, release: j.release, collectionType: snap.collectionType, preparation: prep, missed, recollectionPending: rec.specimen.recollectionPending, requestState: null }),
    };
  }

  async cancel(ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView & Record<string, unknown>> {
    if (typeof input.requestId === 'string' && input.requestId.startsWith('lsr_')) {
      const r = await this.ownedRequest(ctx, input.requestId); if (!r) return fail('REQUEST_NOT_FOUND', 'Request not found');
      const cur = await this.expireRequest(r);
      if (cur.state === 'REVOKED') return this.requestView(cur);
      if (!OPEN_REQUEST.includes(cur.state) && cur.state !== 'ORDERED') return this.requestView(cur);
      // Revoking withdraws staff access to the shared lines and original. An order already placed from it is the patient's own and is cancelled separately.
      const done = await this.d.store.updateRequest(cur.requestId, cur.version, { state: 'REVOKED', revokedAt: iso(this.d.now()) });
      return this.requestView(done);
    }
    const rec = await this.ownedOrder(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const cur = await this.refresh(rec);
    if (TERMINAL.includes(cur.rec.journey.request)) return this.orderView(ctx, cur);
    const snap = await this.d.backend.cancel(rec.ownerSub, rec.bookingId);
    return this.orderView(ctx, await this.refresh(rec, snap));
  }

  // ───────────── payment, handoff ─────────────
  async paymentReference(ctx: CallContext, input: { requestId: string }) {
    const rec = await this.ownedOrder(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const cur = await this.refresh(rec);
    const paymentId = cur.snap.payment.paymentId;
    if (cur.snap.status !== 'PENDING_PAYMENT' || !paymentId) return fail('NO_PAYMENT_DUE', 'No payment is due', { status: cur.snap.status });
    return { reference: paymentId, expiresAt: iso(new Date(this.d.now().getTime() + 30 * 60_000)), provider: 'kiorly-pay' };
  }
  async portalHandoff(ctx: CallContext, input: { requestId?: string }) {
    const facts = await this.d.siteFacts(ctx.siteId);
    const passport = ctx.actor.kind !== 'GUEST' && ctx.actor.subjectId ? ctx.actor.subjectId : null;
    let returnPath = '/patient';
    if (input.requestId) {
      const o = await this.ownedOrder(ctx, input.requestId); const r = o ? null : await this.ownedRequest(ctx, input.requestId);
      if (!o && !r) return fail('REQUEST_NOT_FOUND', 'Request not found');
      returnPath = `/patient/lab/${o ? o.orderId : r!.requestId}`;
    }
    const out = await this.d.issueHandoff({ siteId: ctx.siteId, intent: passport ? 'PORTAL' : 'SIGN_IN', returnPath, facts: { siteServes: !!facts?.siteServes, canonicalHost: facts?.canonicalHost ?? null, callerSub: passport } });
    if (!out.ok) return fail((out as { code: string }).code, 'The portal link could not be issued');
    const ok = out as Extract<typeof out, { ok: true }>;
    return { url: ok.url, expiresAt: ok.expiresAt, audience: { siteId: ctx.siteId, branchId: ctx.branchId } };
  }

  /** Sweeper: brings open orders in line with the lab system (late payments, missed visits, releases, corrections, withdrawals). */
  /** V6-B03 site worklist, view only. The caller has already authorised the staff member. */
  async staffList(siteId: string, organizationId: string, limit: number): Promise<StaffRequestRow[]> {
    const rows = (await this.d.store.listOrdersBySite(siteId, limit)).filter((r) => r.organizationId === organizationId);
    return Promise.all(rows.map(async (r0) => {
      let r = r0; let stale = false;
      try { r = (await this.refresh(r0)).rec; } catch { stale = true; }
      const j = r.journey;
      return { requestId: r.orderId, correlationId: r.correlationId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product: 'LAB' as const, kind: 'ORDER', request: j.request, payment: j.payment, fulfillment: j.fulfillment, startsAt: null, holdExpiresAt: null, createdAt: r.createdAt, updatedAt: r.updatedAt, actions: [], note: stale ? 'MAY_BE_STALE' as const : 'ACT_IN_LAB' as const };
    }));
  }
  async reconcile(limit = 200): Promise<{ checked: number; changed: number; failed: number }> {
    const open = await this.d.store.listOpenOrders(limit); let changed = 0; let failed = 0;
    for (const r of open) { try { const before = r.version; const after = await this.refresh(r); if (after.rec.version !== before) changed++; } catch { failed++; } }
    return { checked: open.length, changed, failed };
  }
  /** Called by the trusted portal after the patient proved their phone. Never by the public site. */
  async claimGuest(i: { siteId: string; organizationId: string; orderId: string; claimant: { sub: string; verifiedPhone: string | null; phoneVerified: boolean } }): Promise<{ claimed: number }> {
    const rec = await this.d.store.getOrder(i.siteId, i.orderId);
    if (!rec || rec.organizationId !== i.organizationId) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (rec.ownerKind !== 'GUEST' || rec.claimedAt) fail('NOT_A_GUEST_BOOKING', 'The order cannot be claimed');
    const phone = i.claimant.verifiedPhone;
    if (!i.claimant.phoneVerified || !phone) return fail('CLAIM_UNVERIFIED', 'The order cannot be claimed');
    if (!rec.contactPhoneHash || phoneHash(rec.siteId, phone) !== rec.contactPhoneHash) fail('CLAIM_CONTACT_MISMATCH', 'The order cannot be claimed');
    const moved = await this.d.backend.claimGuest(rec.ownerSub, i.claimant.sub);
    let n = 0;
    for (const o of await this.d.store.listOrdersByOwner(rec.siteId, rec.ownerSub)) await this.d.store.updateOrder(o.orderId, o.version, { ownerSub: i.claimant.sub, ownerKind: 'PASSPORT', claimedAt: iso(this.d.now()), guestSessionHash: null }).then(() => { n++; }).catch((e) => { if (!(e instanceof LabStoreConflict)) throw e; });
    return { claimed: Math.max(n, moved) };
  }
}
export { isOpenJourney, normaliseText };
