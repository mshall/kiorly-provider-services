import { decideAttribution, type AttributionInput, type ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { applyEvent, newJourney, type CallContext, type Compensation, type JourneyState, type Quote, type RequestAck, type StaffAction, type StaffRequestRow, type StatusView } from '../provider-sites/provider-sites-public';
import {
  ARRIVAL_WINDOW_MINUTES, CARE_NEEDS, GUEST_PREFIX, MAX_ADVANCE_DAYS, MAX_DURATION_MINUTES, MAX_RECURRENCE_WEEKS, MIN_DURATION_MINUTES, MIN_LEAD_HOURS, NURSING_PRODUCT, NURSING_ROUTES, QUOTE_TTL_MS,
  actorKeyOf, blockSpan, checkCoverage, checkFeedback, checkPreferredWindow, checkRecurrence, checkReview, deriveFulfillment, findPreciseKey, guestSessionHash, isGuestSub, isHolding,
  isStaleReplay, moveVisit, overlaps, parseRef, phoneHash, planOccurrences, priceVisits, reconcile, refOf, staffCanTake, travelFeeFor, validContact,
  type CareNeed, type NursingProviderRow, type NursingService, type Reconciliation, type ReviewDecision, type StaffRecord, type VisitRecord, type VisitState, type WindowCheck,
} from './nursing-site-core';
import {
  NursingStoreConflict, type EventRecord, type NursingSiteDeps, type NursingTarget, type RequestRecord, type SiteScope, type StoredQuote,
} from './nursing-site.ports';

/** A refusal the patient or staff member can act on. The adapter turns it into a typed AdapterError; `code` is stable and never carries another tenant's data. */
export class NursingSiteError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); }
}
const fail = (code: string, message: string = code, detail?: Record<string, unknown>): never => { throw new NursingSiteError(code, message, detail); };
const iso = (d: Date): string => d.toISOString();
const ms = (s: string): number => Date.parse(s);
const text = (en: string | null, ar: string | null): { en?: string; ar?: string } => ({ ...(en ? { en } : {}), ...(ar ? { ar } : {}) });
const TERMINAL_REQUEST = ['DECLINED', 'EXPIRED', 'CANCELLED'];
const SHOW_STAFF: readonly VisitState[] = ['ACCEPTED', 'STARTED', 'COMPLETED'];
const SHOW_TIME: readonly VisitState[] = ['ACCEPTED', 'STARTED', 'COMPLETED', 'MISSED', 'CANCELLED'];
export const FULFILLMENT_STEPS = ['CANCEL_VISIT', 'RESCHEDULE_VISIT', 'FEEDBACK'] as const;
export const REPLACE_REASONS = ['STAFF_UNAVAILABLE', 'CREDENTIAL_ISSUE', 'PATIENT_REQUEST', 'CONTINUITY', 'OTHER'] as const;
export const HANDOVER_ITEMS = ['ACCESS_NOTES_SHARED', 'CARE_PLAN_REVIEWED', 'SUPPLIES_CONFIRMED', 'FAMILY_CONTACT_CONFIRMED', 'SAFETY_NOTES_SHARED'] as const;
const PAGE_SIZE = 20;
/** A longer visit costs the published fee once per started multiple of the service duration. */
const unitFeeFor = (svc: NursingService, durationMinutes: number): number => svc.amountMinor * (1 + (durationMinutes > svc.durationMinutes ? Math.ceil((durationMinutes - svc.durationMinutes) / svc.durationMinutes) : 0));

export interface StatusVisit {
  visitId: string; seq: number; state: string; startsAt: string | null; endsAt: string | null; staff: { firstName: string; credential: string } | null; staffChanged: boolean;
  feedbackGiven: boolean; actions: string[];
}
export interface StatusExtra {
  requested: { district: string; preferredFrom: string; preferredTo: string; durationMinutes: number; visits: number; perWeek: number; careNeed: string; requesterKind: string };
  eligibility: { state: string; reason: string | null }; address: { state: string; secureFlowRequired: boolean };
  assigned: StatusVisit[]; remainingVisits: number; consumedVisits: number; scheduleConfirmed: boolean;
  paymentInfo: { state: string; due: boolean; totalMinor: number; paidMinor: number; refundedMinor: number; currency: string };
  actions: string[]; source: { channel: string; commercialSource: string }; serviceRef: string;
}

/**
 * V6-L: the Nursing journey from public catalogue to follow-up, over the platform's existing catalogue, family authority, address book and pay links.
 * This class owns only what a provider site adds: scope and isolation, server pricing and quotes, the REQUESTED visit, the ASSIGNED visit with its workforce rules,
 * direct attribution, the guest identity and its verified claim, the journey record and the compensations that keep money and visits consistent.
 * Marketplace gates (flags, listing state) stay where they are and are never bypassed here.
 */
export class NursingSiteService {
  constructor(private readonly d: NursingSiteDeps, private readonly siteBooking: ProviderSiteBookingService) {}

  // ───────────── scope ─────────────
  private scopeOf(ctx: Pick<CallContext, 'siteId' | 'organizationId' | 'branchId'>): SiteScope { return { siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId }; }
  private async target(s: SiteScope): Promise<NursingTarget> {
    const t = await this.d.backend.scope(s);
    if (!t.providerIds.length) fail('NURSING_NOT_CONNECTED', 'No home nursing service is connected to this site');
    return t;
  }
  private async serving(siteId: string) {
    const f = await this.d.siteFacts(siteId);
    if (!f || !f.siteServes || !f.canonicalHost) fail('SITE_NOT_SERVING', 'This site is not accepting new requests');
    return f!;
  }
  private subjectOf(ctx: CallContext): { kind: 'GUEST' | 'PASSPORT'; id: string } {
    const id = ctx.actor.subjectId;
    if (!id) return fail('ACTOR_REQUIRED', 'A guest session or a signed-in account is required');
    return { kind: ctx.actor.kind === 'GUEST' ? 'GUEST' : 'PASSPORT', id: id! };
  }
  private guestSub(siteId: string, sessionId: string): string { return `${GUEST_PREFIX}${guestSessionHash(siteId, sessionId).slice(0, 32)}`; }
  private async providers(ctx: CallContext): Promise<{ t: NursingTarget; rows: NursingProviderRow[] }> {
    const t = await this.target(this.scopeOf(ctx));
    return { t, rows: (await this.d.backend.listProviders(t)).filter((p) => p.status === 'LIVE') };
  }

  // ───────────── catalogue ─────────────
  private serviceItem(p: NursingProviderRow, s: NursingService) {
    const fees = [p.travelFeeMinor, ...Object.values(p.travelFeeByDistrict)];
    return {
      ref: refOf({ kind: 'SERVICE', providerId: p.providerId, typeId: s.typeId }), kind: 'SERVICE', provider: { ref: p.providerId, name: text(p.nameEn, p.nameAr) }, name: text(s.nameEn, s.nameAr),
      durationMinutes: s.durationMinutes, price: { perVisitMinor: s.amountMinor, currency: s.currency, basis: 'PER_VISIT' },
      travelFee: { fromMinor: Math.min(...fees), toMinor: Math.max(...fees), currency: p.currency, perVisit: true }, recurring: p.recurrence.enabled,
    };
  }
  private packageItem(p: NursingProviderRow, k: NursingProviderRow['packages'][number]) {
    const fees = [p.travelFeeMinor, ...Object.values(p.travelFeeByDistrict)];
    return {
      ref: refOf({ kind: 'PACKAGE', providerId: p.providerId, packageId: k.packageId }), kind: 'PACKAGE', provider: { ref: p.providerId, name: text(p.nameEn, p.nameAr) }, name: text(k.nameEn, k.nameAr),
      visits: k.visits, validDays: k.validDays, price: { totalMinor: k.priceMinor, perVisitMinor: Math.floor(k.priceMinor / k.visits), currency: k.currency, basis: 'PACKAGE' },
      travelFee: { fromMinor: Math.min(...fees), toMinor: Math.max(...fees), currency: p.currency, perVisit: true },
    };
  }
  async catalog(ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) {
    const { rows } = await this.providers(ctx);
    let items: Array<Record<string, unknown> & { ref: string; kind: string }> = [];
    for (const p of rows) { for (const s of p.services) items.push(this.serviceItem(p, s)); for (const k of p.packages) items.push(this.packageItem(p, k)); }
    if (q.category && ['SERVICE', 'PACKAGE'].includes(q.category.toUpperCase())) items = items.filter((i) => i.kind === q.category!.toUpperCase());
    if (q.search) { const n = q.search.trim().toLowerCase(); items = items.filter((i) => JSON.stringify(i.name).toLowerCase().includes(n)); }
    items.sort((a, b) => a.ref.localeCompare(b.ref));
    const from = q.cursor ? Math.max(0, Number.parseInt(q.cursor, 10) || 0) : 0;
    const page = items.slice(from, from + PAGE_SIZE);
    const coverage = [...new Set(rows.flatMap((p) => p.coverageDistricts))].sort();
    return {
      items: page, nextCursor: from + PAGE_SIZE < items.length ? String(from + PAGE_SIZE) : null,
      page: 'HOME', routes: NURSING_ROUTES.map((r) => ({ path: r.path || '/', page: r.page })), coverage: { districts: coverage, granularity: 'DISTRICT' },
      careNeeds: [...CARE_NEEDS], family: { supported: true, requires: 'VERIFIED_ACCOUNT' }, secureFlow: { address: 'PORTAL', documents: 'PORTAL' },
    } as unknown as { items: Array<Record<string, unknown>>; nextCursor: string | null };
  }
  async serviceDetail(ctx: CallContext, ref: string): Promise<Record<string, unknown> | null> {
    const r = parseRef(ref); if (!r) return null;
    const { rows } = await this.providers(ctx);
    const p = rows.find((x) => x.providerId === r.providerId); if (!p) return null;
    const base = { providerCoverage: p.coverageDistricts, recurrence: p.recurrence, cancellationTerms: this.terms(p), eligibilityReview: true, requires: ['ELIGIBILITY_REVIEW', 'ADDRESS_IN_SECURE_FLOW'], careNeeds: [...CARE_NEEDS] };
    if (r.kind === 'SERVICE') { const s = p.services.find((x) => x.typeId === r.typeId); return s ? { ...this.serviceItem(p, s), ...base } : null; }
    const k = p.packages.find((x) => x.packageId === r.packageId); return k ? { ...this.packageItem(p, k), ...base } : null;
  }
  private terms(p: NursingProviderRow): string { return p.cancellationPolicy ?? `FREE_CANCEL_${p.cancellationHours}H_BEFORE_VISIT`; }

  /** Resolve a reference to a live provider inside the site plus the service it prices from. A package is priced as published and staffed like its service. */
  private resolveRef(rows: NursingProviderRow[], ref: unknown): { p: NursingProviderRow; kind: 'SERVICE' | 'PACKAGE'; svc: NursingService; pkg: NursingProviderRow['packages'][number] | null } {
    const r = parseRef(ref); if (!r) return fail('SERVICE_REF_INVALID', 'Unknown service');
    const p = rows.find((x) => x.providerId === r!.providerId); if (!p) return fail('SERVICE_NOT_FOUND', 'Service not found');
    if (r!.kind === 'SERVICE') { const s = p!.services.find((x) => x.typeId === (r as { typeId: string }).typeId); if (!s) return fail('SERVICE_NOT_FOUND', 'Service not found'); return { p: p!, kind: 'SERVICE', svc: s!, pkg: null }; }
    const k = p!.packages.find((x) => x.packageId === (r as { packageId: string }).packageId); const s = k ? p!.services.find((x) => x.typeId === k!.typeId) : undefined;
    if (!k || !s) return fail('SERVICE_NOT_FOUND', 'Service not found');
    return { p: p!, kind: 'PACKAGE', svc: s!, pkg: k! };
  }

  // ───────────── availability: windows, never names ─────────────
  async resources(ctx: CallContext, q: { serviceRef: string; from: string; to: string; district?: string }) {
    const { rows } = await this.providers(ctx);
    const { p, svc } = this.resolveRef(rows, q.serviceRef);
    const cov = checkCoverage(q.district, p.coverageDistricts);
    if (!cov.ok) return fail(cov.code, cov.code === 'DISTRICT_REQUIRED' ? 'Choose your area first' : 'We do not visit this area', { district: cov.district, covered: cov.covered });
    const now = this.d.now(); const from = new Date(Math.max(ms(q.from), now.getTime() + MIN_LEAD_HOURS * 3_600_000)); const to = new Date(Math.min(ms(q.to), now.getTime() + MAX_ADVANCE_DAYS * 86_400_000, from.getTime() + 14 * 86_400_000));
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to <= from) return { options: [], emptyReason: 'NO_AVAILABILITY' as const };
    const staff = (await this.d.store.listStaff([p.providerId])).filter((s) => s.active);
    const holding = await this.d.store.listHoldingVisitsOfProviders([p.providerId], iso(new Date(from.getTime() - 86_400_000)), iso(new Date(to.getTime() + 86_400_000)));
    const options: Array<Record<string, unknown>> = [];
    const step = ARRIVAL_WINDOW_MINUTES * 60_000;
    let t = Math.ceil(from.getTime() / 3_600_000) * 3_600_000;
    for (; t + step <= to.getTime() && options.length < 60; t += step) {
      const startsAt = iso(new Date(t)); const endsAt = iso(new Date(t + svc.durationMinutes * 60_000));
      const free = staff.some((s) => staffCanTake(s, { minCredential: svc.minCredential, district: cov.district, startsAt, endsAt }).ok && !this.hasConflict(s, holding, startsAt, endsAt, null));
      if (free) options.push({ startsAt, arrivalWindowEndsAt: iso(new Date(t + step)), available: true });
    }
    return { options, emptyReason: options.length ? ('NONE' as const) : ('NO_AVAILABILITY' as const) };
  }
  private hasConflict(s: StaffRecord, holding: readonly VisitRecord[], startsAt: string, endsAt: string, ignoreVisitId: string | null): boolean {
    const me = blockSpan(startsAt, endsAt, s.travelBufferMinutes);
    return holding.some((v) => v.staffId === s.staffId && v.visitId !== ignoreVisitId && isHolding(v.status) && overlaps(me, { from: v.blockFrom, to: v.blockTo }));
  }

  // ───────────── quote ─────────────
  async quote(ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string; district?: string; visits?: number; perWeek?: number; durationMinutes?: number }): Promise<Quote & Record<string, unknown>> {
    if (!Array.isArray(input.serviceRefs) || input.serviceRefs.length !== 1) return fail('ONE_SERVICE_PER_QUOTE', 'Quote one service or package at a time');
    const subj = this.subjectOf(ctx);
    const { rows } = await this.providers(ctx);
    const { p, kind, svc, pkg } = this.resolveRef(rows, input.serviceRefs[0]);
    const cov = checkCoverage(input.district, p.coverageDistricts);
    if (!cov.ok) {
      const alternatives = cov.code === 'OUT_OF_COVERAGE' ? rows.filter((x) => x.providerId !== p.providerId && x.coverageDistricts.includes(cov.district!)).map((x) => ({ provider: x.providerId, name: text(x.nameEn, x.nameAr) })).slice(0, 3) : [];
      return fail(cov.code, cov.code === 'DISTRICT_REQUIRED' ? 'Choose your area first' : 'We do not visit this area', { district: cov.district, covered: cov.covered, alternatives });
    }
    const wantVisits = kind === 'PACKAGE' ? pkg!.visits : (input.visits ?? 1);
    // A package of visits can always be spread by the dispatcher; a plain service repeats only when the provider publishes recurring visits.
    const rec = checkRecurrence({ visits: wantVisits, perWeek: input.perWeek ?? 1 }, kind === 'PACKAGE' ? { enabled: true, maxVisitsPerWeek: 7, maxWeeks: MAX_RECURRENCE_WEEKS } : p.recurrence);
    if (!rec.ok) return fail(rec.code, 'These visit settings are not offered', { recurrence: p.recurrence });
    const dur = input.durationMinutes ?? svc.durationMinutes;
    if (!Number.isInteger(dur) || dur < Math.max(MIN_DURATION_MINUTES, svc.durationMinutes) || dur > MAX_DURATION_MINUTES) return fail('DURATION_INVALID', 'Duration not offered', { minMinutes: svc.durationMinutes, maxMinutes: MAX_DURATION_MINUTES });
    if (kind === 'PACKAGE' && dur !== svc.durationMinutes) return fail('DURATION_INVALID', 'A package visit has its published duration');
    const unit = unitFeeFor(svc, dur);
    const price = priceVisits({ unitFeeMinor: unit, travelFeeMinor: travelFeeFor(p, cov.district), visits: rec.visits, currency: svc.currency, pkg: kind === 'PACKAGE' ? { visits: pkg!.visits, priceMinor: pkg!.priceMinor } : null });
    const now = this.d.now(); const quoteId = this.d.newId('nsq');
    const stored: StoredQuote = {
      quoteId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, actorKey: actorKeyOf(subj.kind, subj.id), providerId: p.providerId, clinicId: p.clinicId, serviceKind: kind,
      serviceRef: input.serviceRefs[0]!, typeId: svc.typeId, district: cov.district, visits: price.visits, perWeek: rec.perWeek, durationMinutes: dur, perVisitServiceMinor: price.perVisitServiceMinor,
      serviceTotalMinor: price.serviceTotalMinor, travelTotalMinor: price.travelTotalMinor, totalMinor: price.totalMinor, currency: price.currency, validUntil: iso(new Date(now.getTime() + QUOTE_TTL_MS)), createdAt: iso(now),
    };
    await this.d.store.saveQuote(stored);
    return {
      quoteId, total: { amountMinor: price.totalMinor, currency: price.currency }, mandatoryFees: price.travelTotalMinor > 0 ? [{ code: 'TRAVEL_FEE', amount: { amountMinor: price.travelTotalMinor, currency: price.currency } }] : [],
      durationMinutes: dur, validUntil: stored.validUntil, estimate: true, cancellationTerms: this.terms(p),
      lines: { visits: price.visits, perVisitServiceMinor: price.perVisitServiceMinor, serviceTotalMinor: price.serviceTotalMinor, travelPerVisitMinor: travelFeeFor(p, cov.district), travelTotalMinor: price.travelTotalMinor, basis: price.basis },
      estimateNote: 'ELIGIBILITY_REVIEW_MAY_CHANGE_VISITS', secureFlowRequired: ['ADDRESS', 'DOCUMENTS'], paymentDue: 'AFTER_SCHEDULE_CONFIRMED',
    };
  }
  private async loadQuote(ctx: CallContext, quoteId: unknown): Promise<StoredQuote> {
    if (typeof quoteId !== 'string' || !quoteId) return fail('QUOTE_REQUIRED', 'A quote is required');
    const q = await this.d.store.getQuote(quoteId as string);
    const subj = this.subjectOf(ctx);
    if (!q || q.siteId !== ctx.siteId || q.organizationId !== ctx.organizationId || q.branchId !== ctx.branchId || q.actorKey !== actorKeyOf(subj.kind, subj.id)) return fail('QUOTE_NOT_FOUND', 'Quote not found');
    if (ms(q!.validUntil) < this.d.now().getTime()) return fail('QUOTE_EXPIRED', 'This quote has expired; request a new one');
    return q!;
  }

  // ───────────── request: the REQUESTED visit ─────────────
  private ackOf(r: RequestRecord): RequestAck {
    const state = r.journey.request === 'CONFIRMED' ? 'CONFIRMED' : r.journey.request === 'UNDER_REVIEW' ? 'UNDER_REVIEW' : 'RECEIVED';
    return { requestId: r.requestId, correlationId: r.correlationId, state, expectedResponse: r.journey.request === 'CONFIRMED' ? null : 'ELIGIBILITY_REVIEW', paymentRequired: r.quotedTotalMinor > 0, reservationExpiresAt: null };
  }
  async request(ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }): Promise<RequestAck> {
    const key = ctx.idempotencyKey ?? fail('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key required');
    const prior = await this.d.store.findByRequestKey(ctx.siteId, key as string);
    if (prior) { if (prior.quoteId !== input.quoteId) fail('IDEMPOTENCY_MISMATCH', 'Key reused with a different quote'); return this.ackOf(prior); }
    const facts = await this.serving(ctx.siteId);
    const subj = this.subjectOf(ctx);
    const precise = findPreciseKey(input.payload ?? {}); if (precise) fail('PRECISE_DETAILS_NOT_ACCEPTED_HERE', 'An exact address and documents are collected only in the secure portal', { at: precise, secureFlow: 'PORTAL_HANDOFF' });
    const quote = await this.loadQuote(ctx, input.quoteId);
    if (input.payload?.consent !== true) fail('CONSENT_REQUIRED', 'Consent to send this request through Kiorly is required');
    const need = String(input.payload?.careNeed ?? '') as CareNeed; if (!(CARE_NEEDS as readonly string[]).includes(need)) fail('CARE_NEED_REQUIRED', 'Choose the kind of care needed', { allowed: CARE_NEEDS });
    // Everything is decided again now: provider live, area covered, price. The quote only names what the requester saw.
    const { rows } = await this.providers(ctx);
    const { p, svc, pkg, kind } = this.resolveRef(rows, quote.serviceRef);
    const cov = checkCoverage(quote.district, p.coverageDistricts); if (!cov.ok) fail('OUT_OF_COVERAGE', 'We no longer visit this area', { district: cov.district, covered: cov.covered });
    const price = priceVisits({ unitFeeMinor: unitFeeFor(svc, quote.durationMinutes), travelFeeMinor: travelFeeFor(p, quote.district), visits: quote.visits, currency: svc.currency, pkg: kind === 'PACKAGE' ? { visits: pkg!.visits, priceMinor: pkg!.priceMinor } : null });
    const totalNow = price.totalMinor;
    if (totalNow !== quote.totalMinor) fail('QUOTE_STALE', 'The price changed; request a new quote', { total: { amountMinor: totalNow, currency: svc.currency } });
    const now = this.d.now();
    const win = checkPreferredWindow(input.payload?.preferredFrom, input.payload?.preferredTo, now, quote.durationMinutes);
    if (!win.ok) return fail((win as Extract<WindowCheck, { ok: false }>).code, 'Choose a time window when someone will be home');

    // Who is asking, and for whom. A family request needs a verified account and the family authority as it is NOW.
    let requesterKind: RequestRecord['requesterKind']; let requesterSub: string; let subjectSub: string; let subjectKey: string | null = null; let guestHash: string | null = null; let contactPhoneHash: string | null = null;
    const person = typeof input.payload?.person === 'string' && input.payload.person ? input.payload.person : null;
    if (subj.kind === 'GUEST') {
      if (person || ctx.actor.kind === 'DELEGATE') fail('FAMILY_REQUIRES_VERIFIED_ACCOUNT', 'Sign in with your verified account to request care for a family member');
      const c = validContact(input.contact); if (!c.ok) return fail((c as { code: string }).code, 'Name and a valid phone number are required');
      const ok = c as { ok: true; name: string; phone: string };
      requesterKind = 'GUEST'; requesterSub = this.guestSub(ctx.siteId, subj.id); subjectSub = requesterSub; guestHash = guestSessionHash(ctx.siteId, subj.id); contactPhoneHash = phoneHash(ctx.siteId, ok.phone);
      await this.d.backend.ensureGuest({ sub: requesterSub, contact: { name: ok.name, phone: ok.phone }, locale: ctx.locale });
    } else if (person || ctx.actor.kind === 'DELEGATE') {
      const dec = await this.d.backend.familyAuthorize(subj.id, person, 'BOOK');
      if (!dec.allowed || !dec.subjectSub) return fail('FAMILY_NOT_AUTHORIZED', 'This person is not available to you', {});
      requesterKind = 'FAMILY'; requesterSub = subj.id; subjectSub = dec.subjectSub!; subjectKey = dec.subjectKey;
    } else { requesterKind = 'SELF'; requesterSub = subj.id; subjectSub = subj.id; }
    let addressRef: string | null = null;
    if (input.payload?.addressRef !== undefined) {
      if (requesterKind === 'GUEST') fail('SIGN_IN_REQUIRED_FOR_ADDRESS', 'Sign in to attach your address securely', { secureFlow: 'PORTAL_HANDOFF' });
      const d2 = await this.d.backend.addressDistrict(subjectSub, String(input.payload.addressRef));
      if (!d2) fail('ADDRESS_NOT_FOUND', 'Address not found in your address book');
      if (d2 !== quote.district) fail('ADDRESS_DISTRICT_MISMATCH', 'The saved address is in a different area than the quote', { quotedDistrict: quote.district });
      addressRef = String(input.payload.addressRef);
    }

    const entry: AttributionInput['entry'] = { via: 'SITE_HOST', host: facts.canonicalHost!, siteId: ctx.siteId, branchId: ctx.branchId, hostOrigin: facts.hostOrigin };
    const att = decideAttribution({ entry, untrusted: input.payload?.campaign as Record<string, unknown> | undefined, direct: await this.d.directAgreement(ctx.organizationId), marketplace: null });
    if (!att.ok) return fail((att as { code: string }).code, 'Attribution refused');
    const attribution = (att as Extract<typeof att, { ok: true }>).attribution;
    const requestId = this.d.newId('nsr');
    const journey = newJourney({ journeyId: requestId, correlationId: ctx.correlationId, siteId: ctx.siteId, product: NURSING_PRODUCT, paymentRequired: quote.totalMinor > 0 });
    const w = win as Extract<WindowCheck, { ok: true }>;
    const rec: RequestRecord = {
      requestId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, correlationId: ctx.correlationId, requestKey: key as string, quoteId: quote.quoteId,
      providerId: p.providerId, clinicId: p.clinicId, serviceKind: kind, serviceRef: quote.serviceRef, typeId: svc.typeId, district: quote.district, careNeed: need,
      requesterSub, requesterKind, subjectSub, subjectKey, guestSessionHash: guestHash, contactPhoneHash, preferredFrom: w.from, preferredTo: w.to, durationMinutes: quote.durationMinutes,
      visitsTotal: quote.visits, perWeek: quote.perWeek, addressState: addressRef ? 'SECURE_REF' : 'NOT_PROVIDED', addressRef, eligibility: 'PENDING', eligibilityReason: null, scheduleConfirmedAt: null,
      journey, channel: attribution.channel, commercialSource: attribution.commercialSource, quotedPerVisitMinor: quote.perVisitServiceMinor, quotedServiceMinor: quote.serviceTotalMinor,
      quotedTravelMinor: quote.travelTotalMinor, quotedTotalMinor: quote.totalMinor, currency: quote.currency, paymentRef: null, paidMinor: 0, refundedMinor: 0, claimedAt: null, open: true,
      version: 1, createdAt: iso(now), updatedAt: iso(now),
    };
    const saved = await this.d.store.createRequest(rec);
    if (saved.created) await this.d.store.appendEvent({ eventKey: `requested:${requestId}`, siteId: ctx.siteId, requestId, visitId: null, kind: 'REQUESTED', actorRef: actorKeyOf(subj.kind, subj.id), data: { requesterKind, district: quote.district, visits: quote.visits }, at: iso(now) });
    return this.ackOf(saved.record);
  }

  // ───────────── access to one request ─────────────
  /** The request, if this actor may act on it RIGHT NOW. Family authority is re-read on every call, so a revoked caregiver loses access at once; a request of someone else looks like a missing one. */
  async owned(ctx: CallContext, requestId: string, perm: 'VIEW' | 'BOOK' | 'PAY' = 'VIEW'): Promise<RequestRecord | null> {
    const rec = await this.d.store.getRequest(ctx.siteId, requestId);
    if (!rec || rec.organizationId !== ctx.organizationId || rec.branchId !== ctx.branchId) return null;
    const subj = this.subjectOf(ctx);
    if (subj.kind === 'GUEST') return rec.requesterKind === 'GUEST' && rec.guestSessionHash === guestSessionHash(ctx.siteId, subj.id) ? rec : null;
    if (rec.requesterSub !== subj.id) return null;
    if (rec.requesterKind === 'FAMILY') { const dec = await this.d.backend.familyAuthorize(subj.id, rec.subjectKey, perm); if (!dec.allowed || dec.subjectSub !== rec.subjectSub) return null; }
    return rec;
  }
  private async mutate(requestId: string, siteId: string, fn: (r: RequestRecord) => Partial<RequestRecord> | null): Promise<RequestRecord> {
    for (let i = 0; i < 4; i++) {
      const cur = await this.d.store.getRequest(siteId, requestId); if (!cur) return fail('REQUEST_NOT_FOUND', 'Request not found');
      const patch = fn(cur); if (!patch) return cur;
      try { return await this.d.store.updateRequest(requestId, cur.version, { ...patch, updatedAt: iso(this.d.now()) }); } catch (e) { if (!(e instanceof NursingStoreConflict)) throw e; }
    }
    return fail('REQUEST_BUSY', 'The request is being changed; try again');
  }
  private advance(j: JourneyState, axis: 'request' | 'payment', to: string, eventId: string): { journey: JourneyState; comps: Compensation[]; outcome: string } {
    const r = applyEvent(j, { eventId, axis, to, seq: j.seq[axis] + 1, at: iso(this.d.now()), correlationId: j.correlationId });
    return { journey: r.state, comps: r.compensations, outcome: r.outcome };
  }
  private isOpenJourney(j: JourneyState): boolean { return !TERMINAL_REQUEST.includes(j.request); }

  // ───────────── confirm: the requester accepts the proposed schedule ─────────────
  async confirm(ctx: CallContext, input: { requestId: string }): Promise<RequestAck> {
    const rec = await this.owned(ctx, input.requestId, 'BOOK'); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (rec.journey.request === 'CONFIRMED') return this.ackOf(rec);
    if (!this.isOpenJourney(rec.journey)) return fail('REQUEST_CLOSED', 'This request is closed', { state: rec.journey.request });
    const visits = await this.d.store.listVisits(rec.siteId, rec.requestId);
    const accepted = visits.some((v) => ['ACCEPTED', 'STARTED', 'COMPLETED'].includes(v.status));
    if (rec.eligibility !== 'ELIGIBLE' || !accepted) return fail('NOT_READY_TO_CONFIRM', 'The nursing team has not finished the review and acceptance yet', { eligibility: rec.eligibility, staffAccepted: accepted });
    const out = await this.mutate(rec.requestId, rec.siteId, (r) => {
      if (r.journey.request === 'CONFIRMED') return null;
      const a = this.advance(r.journey, 'request', 'CONFIRMED', `confirm:${r.requestId}`);
      return { journey: a.journey, scheduleConfirmedAt: iso(this.d.now()) };
    });
    return this.ackOf(out);
  }

  // ───────────── status: requested vs assigned ─────────────
  async refresh(rec: RequestRecord): Promise<RequestRecord> {
    let cur = rec;
    if (cur.journey.payment === 'PENDING' && cur.paymentRef) cur = await this.syncPayment(cur.requestId, cur.siteId);
    const lapsed = ['RECEIVED', 'UNDER_REVIEW'].includes(cur.journey.request) && this.d.now().getTime() > ms(cur.createdAt) + this.d.requestExpiryHours * 3_600_000;
    if (lapsed && !(await this.hasAcceptedVisit(cur))) cur = await this.finishTerminal(cur, 'EXPIRED');
    return cur;
  }
  private async hasAcceptedVisit(r: RequestRecord): Promise<boolean> { return (await this.d.store.listVisits(r.siteId, r.requestId)).some((v) => ['ACCEPTED', 'STARTED', 'COMPLETED'].includes(v.status)); }

  async status(ctx: CallContext, requestId: string): Promise<(StatusView & StatusExtra) | null> {
    const found = await this.owned(ctx, requestId); if (!found) return null;
    const rec = await this.refresh(found);
    return this.viewOf(rec);
  }
  private async viewOf(rec: RequestRecord): Promise<StatusView & StatusExtra> {
    const visits = await this.d.store.listVisits(rec.siteId, rec.requestId);
    const events = await this.d.store.listEvents(rec.siteId, rec.requestId);
    const fb = new Set(events.filter((e) => e.kind === 'FEEDBACK').map((e) => e.visitId));
    const prov = (await this.d.backend.listProviders({ providerIds: [rec.providerId], clinicIds: [rec.clinicId] })).find((p) => p.providerId === rec.providerId);
    const replacedSeqs = new Set(visits.filter((v) => v.replacedFrom).map((v) => v.seq));
    // One line per sequence: the live visit, else the last one that ended.
    const bySeq = new Map<number, VisitRecord>();
    for (const v of [...visits].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) { const cur = bySeq.get(v.seq); if (!cur || isHolding(v.status) || !isHolding(cur.status)) bySeq.set(v.seq, v); }
    const assigned: StatusVisit[] = [];
    for (const v of [...bySeq.values()].sort((a, b) => a.seq - b.seq)) {
      const showStaff = SHOW_STAFF.includes(v.status); const staff = showStaff ? await this.d.store.getStaff(v.providerId, v.staffId) : null;
      const open = this.isOpenJourney(rec.journey);
      const actions: string[] = [];
      if (open && ['ASSIGNED', 'ACCEPTED'].includes(v.status)) actions.push('CANCEL_VISIT');
      if (open && v.status === 'ACCEPTED' && prov && ms(v.startsAt) - this.d.now().getTime() >= prov.cancellationHours * 3_600_000) actions.push('RESCHEDULE_VISIT');
      if (v.status === 'COMPLETED' && !fb.has(v.visitId)) actions.push('FEEDBACK');
      assigned.push({
        visitId: v.visitId, seq: v.seq, state: v.status === 'ASSIGNED' ? 'PENDING_STAFF_ACCEPTANCE' : v.status, startsAt: SHOW_TIME.includes(v.status) ? v.startsAt : null, endsAt: SHOW_TIME.includes(v.status) ? v.endsAt : null,
        staff: staff?.publicFirstName ? { firstName: staff.publicFirstName, credential: staff.credential.kind } : null, staffChanged: replacedSeqs.has(v.seq), feedbackGiven: fb.has(v.visitId), actions,
      });
    }
    const rc = this.reconcileOf(rec, visits, prov ?? null);
    const open = this.isOpenJourney(rec.journey);
    const due = rec.journey.request === 'CONFIRMED' && ['PENDING', 'FAILED'].includes(rec.journey.payment) && rec.quotedTotalMinor > 0;
    const actions: string[] = [];
    if (open) actions.push('CANCEL');
    if (open && rec.journey.request !== 'CONFIRMED' && rec.eligibility === 'ELIGIBLE' && visits.some((v) => ['ACCEPTED'].includes(v.status))) actions.push('CONFIRM');
    if (due) actions.push('PAY');
    if (rec.addressState === 'NOT_PROVIDED' && open) actions.push('SECURE_FLOW');
    return {
      requestId: rec.requestId, request: rec.journey.request, payment: rec.journey.payment, fulfillment: deriveFulfillment(visits, rec.visitsTotal), release: rec.journey.release, updatedAt: rec.updatedAt,
      requested: { district: rec.district, preferredFrom: rec.preferredFrom, preferredTo: rec.preferredTo, durationMinutes: rec.durationMinutes, visits: rec.visitsTotal, perWeek: rec.perWeek, careNeed: rec.careNeed, requesterKind: rec.requesterKind },
      eligibility: { state: rec.eligibility, reason: rec.eligibilityReason }, address: { state: rec.addressState, secureFlowRequired: rec.addressState === 'NOT_PROVIDED' },
      assigned, remainingVisits: open ? rc.remaining : 0, consumedVisits: rc.consumed, scheduleConfirmed: !!rec.scheduleConfirmedAt,
      paymentInfo: { state: rec.journey.payment, due, totalMinor: rec.quotedTotalMinor, paidMinor: rec.paidMinor, refundedMinor: rec.refundedMinor, currency: rec.currency },
      actions, source: { channel: rec.channel, commercialSource: rec.commercialSource }, serviceRef: rec.serviceRef,
    };
  }
  private reconcileOf(rec: RequestRecord, visits: readonly VisitRecord[], _p: NursingProviderRow | null): Reconciliation {
    return reconcile({ visitsTotal: rec.visitsTotal, totalMinor: rec.quotedTotalMinor, paidMinor: rec.paidMinor, refundedMinor: rec.refundedMinor, visits, closed: !this.isOpenJourney(rec.journey) || !rec.open });
  }

  // ───────────── cancel (whole request) ─────────────
  async cancel(ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView & StatusExtra> {
    const rec = await this.owned(ctx, input.requestId, 'BOOK'); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (rec.journey.request === 'CANCELLED') return this.viewOf(rec);
    if (!this.isOpenJourney(rec.journey)) return fail('REQUEST_CLOSED', 'This request is closed', { state: rec.journey.request });
    const visits = await this.d.store.listVisits(rec.siteId, rec.requestId);
    if (visits.some((v) => v.status === 'STARTED')) return fail('VISIT_IN_PROGRESS', 'A visit is in progress; cancel after it ends');
    for (const v of visits.filter((x) => ['ASSIGNED', 'ACCEPTED'].includes(x.status))) await this.endVisit(v, 'CANCELLED', { endKind: 'PATIENT_CANCEL', consumed: false });
    const out = await this.finishTerminal(rec, 'CANCELLED');
    return this.viewOf(out);
  }
  /** Moves a request to a terminal state exactly once, then settles money: a payment already captured for a visit that will not happen goes back in the same step. */
  private async finishTerminal(rec: RequestRecord, to: 'CANCELLED' | 'EXPIRED' | 'DECLINED'): Promise<RequestRecord> {
    let comps: Compensation[] = [];
    const out = await this.mutate(rec.requestId, rec.siteId, (r) => {
      if (r.journey.request === to) return null;
      const a = this.advance(r.journey, 'request', to, `terminal:${r.requestId}:${to}`);
      comps = a.comps; return { journey: a.journey, open: false };
    });
    if (comps.length || out.paidMinor > out.refundedMinor) return this.settle(out);
    return out;
  }
  /** Refund what was paid beyond the value of the visits that really happened. Idempotent: one refund key per request; replays change nothing. */
  private async settle(rec: RequestRecord): Promise<RequestRecord> {
    if (!rec.paymentRef || rec.paidMinor <= rec.refundedMinor || this.isOpenJourney(rec.journey)) return rec;
    const visits = await this.d.store.listVisits(rec.siteId, rec.requestId);
    const rc = reconcile({ visitsTotal: rec.visitsTotal, totalMinor: rec.quotedTotalMinor, paidMinor: rec.paidMinor, refundedMinor: rec.refundedMinor, visits, closed: true });
    if (rc.refundDueMinor <= 0) return rec;
    const got = await this.d.backend.refund({ reference: rec.paymentRef, amountMinor: rc.refundDueMinor, key: `refund:${rec.requestId}:final`, reason: 'NURSING_UNUSED_VISITS' });
    const first = await this.d.store.appendEvent({ eventKey: `refund:${rec.requestId}:final`, siteId: rec.siteId, requestId: rec.requestId, visitId: null, kind: 'REFUND', actorRef: 'system', data: { amountMinor: got.refundedMinor }, at: iso(this.d.now()) });
    if (!first) return (await this.d.store.getRequest(rec.siteId, rec.requestId)) ?? rec;
    return this.mutate(rec.requestId, rec.siteId, (r) => {
      let j = r.journey;
      if (j.payment === 'PAID') j = this.advance(j, 'payment', 'REFUND_PENDING', `refund-pending:${r.requestId}`).journey;
      if (j.payment === 'REFUND_PENDING') j = this.advance(j, 'payment', 'REFUNDED', `refunded:${r.requestId}`).journey;
      return { journey: j, refundedMinor: r.refundedMinor + got.refundedMinor };
    });
  }

  // ───────────── patient steps on an assigned visit ─────────────
  async fulfillment(ctx: CallContext, input: { requestId: string; step: string; visitId?: string; preferredFrom?: string; preferredTo?: string; score?: number; tags?: string[] }): Promise<StatusView & StatusExtra> {
    const step = input.step;
    if (!(FULFILLMENT_STEPS as readonly string[]).includes(step)) return fail('STEP_UNKNOWN', 'Unknown step', { allowed: FULFILLMENT_STEPS });
    const rec = await this.owned(ctx, input.requestId, 'BOOK'); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const v = input.visitId ? await this.d.store.getVisit(rec.siteId, input.visitId) : null;
    if (!v || v.requestId !== rec.requestId) return fail('VISIT_NOT_FOUND', 'Visit not found');
    const prov = (await this.d.backend.listProviders({ providerIds: [rec.providerId], clinicIds: [rec.clinicId] })).find((p) => p.providerId === rec.providerId);
    const hours = prov?.cancellationHours ?? 24; const now = this.d.now();
    const late = ms(v!.startsAt) - now.getTime() < hours * 3_600_000;
    if (step === 'FEEDBACK') {
      if (v!.status !== 'COMPLETED') return fail('VISIT_NOT_COMPLETED', 'Feedback is possible after the visit');
      const f = checkFeedback(input.score, input.tags); if (!f.ok) return fail((f as { code: string }).code, 'Feedback not valid');
      const ok = f as { ok: true; score: number; tags: string[] };
      const added = await this.d.store.appendEvent({ eventKey: `feedback:${v!.visitId}`, siteId: rec.siteId, requestId: rec.requestId, visitId: v!.visitId, kind: 'FEEDBACK', actorRef: actorKeyOf('PATIENT', rec.requesterSub), data: { score: ok.score, tags: ok.tags }, at: iso(now) });
      if (!added) { const prev = (await this.d.store.listEvents(rec.siteId, rec.requestId)).find((e) => e.eventKey === `feedback:${v!.visitId}`); if (prev && (prev.data.score !== ok.score || JSON.stringify(prev.data.tags) !== JSON.stringify(ok.tags))) return fail('FEEDBACK_ALREADY_GIVEN', 'Feedback was already sent for this visit'); }
      return this.viewOf(rec);
    }
    if (!this.isOpenJourney(rec.journey)) return fail('REQUEST_CLOSED', 'This request is closed');
    if (!['ASSIGNED', 'ACCEPTED'].includes(v!.status)) { if (v!.status === 'CANCELLED') return this.viewOf(rec); return fail('VISIT_NOT_CHANGEABLE', 'This visit can no longer be changed', { state: v!.status }); }
    if (step === 'CANCEL_VISIT') {
      // A late cancel still frees the staff member's time but uses up one purchased visit, exactly as the published terms say.
      await this.endVisit(v!, 'CANCELLED', { endKind: late && v!.status === 'ACCEPTED' ? 'PATIENT_CANCEL_LATE' : 'PATIENT_CANCEL', consumed: late && v!.status === 'ACCEPTED' });
      return this.viewOf((await this.d.store.getRequest(rec.siteId, rec.requestId)) ?? rec);
    }
    // RESCHEDULE_VISIT: free the staff member now; the dispatcher assigns the same sequence again inside the new window.
    if (late && v!.status === 'ACCEPTED') return fail('RESCHEDULE_TOO_LATE', 'Too close to the visit to move it; cancel under the published terms instead', { cancellationHours: hours });
    const w = checkPreferredWindow(input.preferredFrom, input.preferredTo, now, rec.durationMinutes); if (!w.ok) return fail((w as { code: string }).code, 'Choose a time window when someone will be home');
    await this.endVisit(v!, 'CANCELLED', { endKind: 'PATIENT_CANCEL', consumed: false });
    const ww = w as Extract<WindowCheck, { ok: true }>;
    const out = await this.mutate(rec.requestId, rec.siteId, () => ({ preferredFrom: ww.from, preferredTo: ww.to, scheduleConfirmedAt: null }));
    await this.d.store.appendEvent({ eventKey: `reschedule:${v!.visitId}`, siteId: rec.siteId, requestId: rec.requestId, visitId: v!.visitId, kind: 'RESCHEDULE_REQUESTED', actorRef: actorKeyOf('PATIENT', rec.requesterSub), data: { seq: v!.seq }, at: iso(now) });
    return this.viewOf(out);
  }
  private async endVisit(v: VisitRecord, to: VisitState, p: { endKind: VisitRecord['endKind']; consumed: boolean; extra?: Partial<VisitRecord> }): Promise<VisitRecord> {
    const m = moveVisit(v.status, to); if (!m.ok) return fail('ILLEGAL_TRANSITION', 'That change is not possible now', { from: v.status, to });
    if (!m.changed) return v;
    for (let i = 0; i < 4; i++) {
      const cur = (await this.d.store.getVisit(v.siteId, v.visitId))!;
      if (cur.status === to) return cur; // someone else already made the same move
      const mv = moveVisit(cur.status, to); if (!mv.ok) return fail('ILLEGAL_TRANSITION', 'That change is not possible now', { from: cur.status, to });
      try { return await this.d.store.updateVisit(cur.visitId, cur.version, { status: to, endKind: p.endKind, consumed: p.consumed, updatedAt: iso(this.d.now()), ...(p.extra ?? {}) }); } catch (e) { if (!(e instanceof NursingStoreConflict)) throw e; }
    }
    return fail('VISIT_BUSY', 'The visit is being changed; try again');
  }

  // ───────────── payment ─────────────
  async paymentReference(ctx: CallContext, input: { requestId: string }) {
    const rec = await this.owned(ctx, input.requestId, 'PAY'); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const cur = await this.refresh(rec);
    if (cur.journey.request !== 'CONFIRMED') fail('NOT_PAYABLE_YET', 'Payment opens after the schedule is confirmed', { request: cur.journey.request });
    if (cur.quotedTotalMinor <= 0) fail('NO_PAYMENT_DUE', 'No payment is due');
    if (!['PENDING', 'FAILED'].includes(cur.journey.payment)) fail('NO_PAYMENT_DUE', 'No payment is due', { payment: cur.journey.payment });
    const attempts = (await this.d.store.listEvents(cur.siteId, cur.requestId)).filter((e) => e.kind === 'CHARGE_CREATED').length;
    // The same attempt number returns the same checkout (the pay link is keyed by it); a failed charge opens the next attempt.
    const n = cur.journey.payment === 'FAILED' ? attempts + 1 : Math.max(1, attempts);
    const c = await this.d.backend.createCharge({ requestId: cur.requestId, chargeKey: `${cur.requestId}-${n}`, sub: cur.requesterSub, providerId: cur.providerId, clinicId: cur.clinicId, amountMinor: cur.quotedTotalMinor, currency: cur.currency });
    await this.d.store.appendEvent({ eventKey: `charge:${cur.requestId}:${n}`, siteId: cur.siteId, requestId: cur.requestId, visitId: null, kind: 'CHARGE_CREATED', actorRef: 'system', data: { reference: c.reference }, at: iso(this.d.now()) });
    await this.mutate(cur.requestId, cur.siteId, (r) => (r.paymentRef === c.reference ? null : { paymentRef: c.reference, journey: r.journey.payment === 'FAILED' ? this.advance(r.journey, 'payment', 'PENDING', `retry:${r.requestId}:${n}`).journey : r.journey }));
    return { reference: c.reference, expiresAt: c.expiresAt, provider: 'kiorly-pay' };
  }
  /** A payment event from the payment service (capture, failure). Duplicates and out-of-order events are ignored by the journey; a capture after the request ended is refunded. */
  async onPaymentEvent(ev: { siteId: string; requestId: string; eventId: string; seq: number; to: 'AUTHORIZED' | 'PAID' | 'FAILED'; amountMinor?: number }): Promise<{ outcome: string }> {
    const rec = await this.d.store.getRequest(ev.siteId, ev.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    let outcome = 'DUPLICATE'; let comps: Compensation[] = [];
    const out = await this.mutate(rec.requestId, rec.siteId, (r) => {
      const a = applyEvent(r.journey, { eventId: ev.eventId, axis: 'payment', to: ev.to, seq: ev.seq, at: iso(this.d.now()), correlationId: r.correlationId });
      outcome = a.outcome; comps = a.compensations;
      if (a.outcome === 'DUPLICATE') return null;
      if (a.outcome === 'APPLIED') return { journey: a.state, ...(ev.to === 'PAID' ? { paidMinor: ev.amountMinor ?? r.quotedTotalMinor } : {}) };
      return { journey: a.state };
    });
    if (outcome === 'APPLIED' && (comps.length || (!this.isOpenJourney(out.journey) && out.paidMinor > out.refundedMinor))) await this.settle(out);
    return { outcome };
  }
  /** Poll fallback for a missed callback: reads the charge as the payment service holds it now and applies it once. */
  async syncPayment(requestId: string, siteId: string): Promise<RequestRecord> {
    const rec = await this.d.store.getRequest(siteId, requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (!rec.paymentRef || rec.journey.payment !== 'PENDING') return rec;
    const st = await this.d.backend.chargeState(rec.paymentRef);
    if (st === 'CAPTURED') await this.onPaymentEvent({ siteId, requestId, eventId: `pay:${rec.paymentRef}:captured`, seq: rec.journey.seq.payment + 1, to: 'PAID', amountMinor: rec.quotedTotalMinor });
    else if (st === 'FAILED') await this.onPaymentEvent({ siteId, requestId, eventId: `pay:${rec.paymentRef}:failed`, seq: rec.journey.seq.payment + 1, to: 'FAILED' });
    return (await this.d.store.getRequest(siteId, requestId)) ?? rec;
  }

  // ───────────── handoff to the secure portal ─────────────
  async portalHandoff(ctx: CallContext, input: { requestId?: string }) {
    const facts = await this.d.siteFacts(ctx.siteId);
    const passport = ctx.actor.kind !== 'GUEST' && ctx.actor.subjectId ? ctx.actor.subjectId : null;
    let returnPath = '/patient';
    if (input.requestId) {
      const rec = await this.owned(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
      returnPath = `/patient/nursing/requests/${rec.requestId}${rec.addressState === 'NOT_PROVIDED' ? '/secure' : ''}`;
    }
    const intent = passport ? 'PORTAL' : 'SIGN_IN';
    const out = await this.siteBooking.issueHandoff({ siteId: ctx.siteId, intent, returnPath, facts: { siteServes: !!facts?.siteServes, canonicalHost: facts?.canonicalHost ?? null, callerSub: passport } });
    if (!out.ok) return fail(out.code, 'The portal link could not be issued');
    const ok = out as Extract<typeof out, { ok: true }>;
    return { url: ok.url, expiresAt: ok.record.expiresAt.toISOString(), audience: { siteId: ctx.siteId, branchId: ctx.branchId } };
  }
  /** Called by the trusted portal once the requester added the address in the secure flow. Never by the public site. */
  async attachSecureAddress(i: { siteId: string; organizationId: string; requestId: string; claimantSub: string; addressRef: string }): Promise<{ attached: boolean }> {
    const rec = await this.d.store.getRequest(i.siteId, i.requestId);
    if (!rec || rec.organizationId !== i.organizationId || rec.requesterSub !== i.claimantSub) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (rec.requesterKind === 'FAMILY') { const dec = await this.d.backend.familyAuthorize(i.claimantSub, rec.subjectKey, 'BOOK'); if (!dec.allowed) return fail('REQUEST_NOT_FOUND', 'Request not found'); }
    const district = await this.d.backend.addressDistrict(rec.subjectSub, i.addressRef); if (!district) return fail('ADDRESS_NOT_FOUND', 'Address not found');
    if (district !== rec.district) return fail('ADDRESS_DISTRICT_MISMATCH', 'The address is in a different area than the quote', { quotedDistrict: rec.district });
    if (rec.addressRef === i.addressRef) return { attached: false };
    await this.mutate(rec.requestId, rec.siteId, () => ({ addressState: 'SECURE_REF', addressRef: i.addressRef }));
    return { attached: true };
  }
  /** Called by the trusted portal after the guest proved their phone. Moves the guest's requests to the verified account. */
  async claimGuest(i: { siteId: string; organizationId: string; requestId: string; claimant: { sub: string; verifiedPhone: string | null; phoneVerified: boolean } }): Promise<{ claimed: number }> {
    const rec = await this.d.store.getRequest(i.siteId, i.requestId);
    if (!rec || rec.organizationId !== i.organizationId || rec.requesterKind !== 'GUEST') return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (!i.claimant.phoneVerified || !i.claimant.verifiedPhone || phoneHash(i.siteId, i.claimant.verifiedPhone) !== rec.contactPhoneHash) return fail('CLAIM_NOT_VERIFIED', 'The verified phone does not match this request');
    const guestSub = rec.requesterSub;
    const mine = (await this.d.store.listRequestsByOwner(i.siteId, guestSub));
    for (const r of mine) await this.mutate(r.requestId, i.siteId, () => ({ requesterSub: i.claimant.sub, subjectSub: i.claimant.sub, requesterKind: 'SELF', guestSessionHash: null, claimedAt: iso(this.d.now()) }));
    await this.d.backend.claimGuest(guestSub, i.claimant.sub);
    return { claimed: mine.length };
  }

  // ═════════════ staff side: eligibility, assignment, acceptance, replacement ═════════════
  private async staffRole(sub: string, scope: SiteScope, need: 'DISPATCHER' | 'NURSE'): Promise<{ staffId: string | null; branchIds: readonly string[] | null }> {
    const r = await this.d.staffAuth.rolesOf(sub, scope);
    if (!r.roles.has(need)) return fail('FORBIDDEN', 'Not allowed');
    if (r.branchIds && scope.branchId && !r.branchIds.includes(scope.branchId)) return fail('FORBIDDEN', 'Not allowed');
    return { staffId: r.staffId, branchIds: r.branchIds };
  }
  private async staffRequest(scope: SiteScope, requestId: string): Promise<RequestRecord> {
    const rec = await this.d.store.getRequest(scope.siteId, requestId);
    if (!rec || rec.organizationId !== scope.organizationId || rec.branchId !== scope.branchId) return fail('REQUEST_NOT_FOUND', 'Request not found');
    return rec;
  }
  private async staffProvider(scope: SiteScope, providerId: string): Promise<NursingProviderRow> {
    const t = await this.target(scope);
    const p = await this.d.backend.getProvider(t, providerId); if (!p) return fail('PROVIDER_NOT_FOUND', 'Not found');
    return p;
  }

  // ───────────── website staff worklist (V6 B05) ─────────────
  /** Does the staff port make this account a dispatcher here, right now? */
  async mayDispatch(sub: string, scope: SiteScope): Promise<boolean> {
    try { await this.staffRole(sub, scope, 'DISPATCHER'); return true; } catch (e) { if (e instanceof NursingSiteError) return false; throw e; }
  }
  /** Rows carry ids, states and times only. The caller filters them by the port (mayDispatch). */
  async staffList(siteId: string, organizationId: string, limit: number): Promise<StaffRequestRow[]> {
    const rows: StaffRequestRow[] = [];
    for (const r of await this.d.store.listSiteRequests(siteId, limit)) if (r.organizationId === organizationId) rows.push(await this.staffRow(await this.refresh(r)));
    return rows;
  }
  async staffGet(siteId: string, organizationId: string, requestId: string): Promise<StaffRequestRow | null> {
    const r = await this.d.store.getRequest(siteId, requestId);
    return r && r.organizationId === organizationId ? this.staffRow(await this.refresh(r)) : null;
  }
  /** START_REVIEW or DECLINE. There is no CONFIRM here: it needs a named staff member who has accepted the visit. */
  async staffAct(actorSub: string, scope: Omit<SiteScope, 'branchId'>, requestId: string, action: StaffAction): Promise<void> {
    const found = await this.d.store.getRequest(scope.siteId, requestId);
    if (!found || found.organizationId !== scope.organizationId) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const at: SiteScope = { siteId: scope.siteId, organizationId: scope.organizationId, branchId: found.branchId };
    await this.staffRole(actorSub, at, 'DISPATCHER');
    if (!(await this.staffRow(found)).actions.includes(action)) return fail('INVALID_TRANSITION', 'That change is not possible now');
    const opKey = this.d.newId('wl');
    if (action === 'DECLINE') { await this.reviewEligibility(actorSub, at, requestId, { decision: 'INELIGIBLE', reason: 'OTHER' }, opKey); return; }
    await this.mutate(requestId, at.siteId, (r) => (r.journey.request === 'RECEIVED' ? { journey: this.advance(r.journey, 'request', 'UNDER_REVIEW', `review:${r.requestId}:${opKey}`).journey } : null));
    await this.d.store.appendEvent({ eventKey: `review-start:${requestId}:${opKey}`, siteId: at.siteId, requestId, visitId: null, kind: 'REVIEW_STARTED', actorRef: actorKeyOf('STAFF', actorSub), data: {}, at: iso(this.d.now()) });
  }
  private async staffRow(r: RequestRecord): Promise<StaffRequestRow> {
    const j = r.journey; const visits = await this.d.store.listVisits(r.siteId, r.requestId);
    const waiting = j.request === 'RECEIVED' || j.request === 'UNDER_REVIEW';
    // With a visit already assigned, ending the request belongs to dispatch (the visit must be released first).
    const actions: StaffAction[] = !waiting || visits.some((v) => isHolding(v.status)) ? [] : j.request === 'RECEIVED' ? ['START_REVIEW', 'DECLINE'] : ['DECLINE'];
    return { requestId: r.requestId, correlationId: r.correlationId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product: 'NURSING', kind: 'APPOINTMENT', request: j.request, payment: j.payment, fulfillment: deriveFulfillment(visits, r.visitsTotal), startsAt: r.preferredFrom, holdExpiresAt: waiting ? iso(new Date(ms(r.createdAt) + this.d.requestExpiryHours * 3_600_000)) : null, createdAt: r.createdAt, updatedAt: r.updatedAt, actions, note: null };
  }

  async upsertStaff(actorSub: string, scope: SiteScope, s: Omit<StaffRecord, 'version' | 'siteScope'>): Promise<StaffRecord> {
    await this.staffRole(actorSub, scope, 'DISPATCHER');
    await this.staffProvider(scope, s.providerId);
    if (s.travelBufferMinutes < 0 || s.travelBufferMinutes > 180) return fail('BUFFER_INVALID', 'Travel buffer must be 0 to 180 minutes');
    const prev = await this.d.store.getStaff(s.providerId, s.staffId);
    return this.d.store.upsertStaff({ ...s, siteScope: scope.organizationId, version: (prev?.version ?? 0) + 1 });
  }
  async dispatchQueue(actorSub: string, scope: SiteScope) {
    await this.staffRole(actorSub, scope, 'DISPATCHER');
    const open = await this.d.store.listOpenRequests(scope.siteId, 200);
    const rows = [];
    for (const r of open.filter((x) => x.organizationId === scope.organizationId && x.branchId === scope.branchId)) {
      const visits = await this.d.store.listVisits(r.siteId, r.requestId);
      let authority: 'NOT_APPLICABLE' | 'ACTIVE' | 'REVOKED' = 'NOT_APPLICABLE';
      if (r.requesterKind === 'FAMILY') authority = (await this.d.backend.familyAuthorize(r.requesterSub, r.subjectKey, 'BOOK')).allowed ? 'ACTIVE' : 'REVOKED';
      const rc = reconcile({ visitsTotal: r.visitsTotal, totalMinor: r.quotedTotalMinor, paidMinor: r.paidMinor, refundedMinor: r.refundedMinor, visits, closed: false });
      rows.push({
        requestId: r.requestId, correlationId: r.correlationId, request: r.journey.request, payment: r.journey.payment, eligibility: r.eligibility, district: r.district, careNeed: r.careNeed, requesterKind: r.requesterKind, requesterAuthority: authority,
        preferredFrom: r.preferredFrom, preferredTo: r.preferredTo, durationMinutes: r.durationMinutes, visitsTotal: r.visitsTotal, remaining: rc.remaining, addressState: r.addressState, serviceRef: r.serviceRef,
        unassignedSeqs: Array.from({ length: r.visitsTotal }, (_, i) => i + 1).filter((q) => !visits.some((v) => v.seq === q && (isHolding(v.status) || v.consumed))),
        visits: visits.map((v) => ({ visitId: v.visitId, seq: v.seq, state: v.status, staffId: v.staffId, startsAt: v.startsAt, endsAt: v.endsAt })), source: { channel: r.channel, commercialSource: r.commercialSource },
      });
    }
    return rows;
  }
  async reviewEligibility(actorSub: string, scope: SiteScope, requestId: string, decision: ReviewDecision, opKey: string): Promise<RequestRecord> {
    await this.staffRole(actorSub, scope, 'DISPATCHER');
    const rec = await this.staffRequest(scope, requestId);
    if (!this.isOpenJourney(rec.journey)) {
      const seen = (await this.d.store.listEvents(rec.siteId, requestId)).some((e) => e.eventKey === `review:${requestId}:${opKey}`);
      if (seen) return rec;
      return fail('REQUEST_CLOSED', 'This request is closed');
    }
    const chk = checkReview(decision, rec.addressState); if (!chk.ok) return fail((chk as { code: string }).code, 'Review decision not valid');
    const first = await this.d.store.appendEvent({ eventKey: `review:${requestId}:${opKey}`, siteId: rec.siteId, requestId, visitId: null, kind: 'ELIGIBILITY_REVIEWED', actorRef: actorKeyOf('STAFF', actorSub), data: { decision: decision.decision, reason: decision.reason ?? null }, at: iso(this.d.now()) });
    if (!first) return rec;
    let out = await this.mutate(requestId, rec.siteId, (r) => {
      let j = r.journey;
      if (j.request === 'RECEIVED') j = this.advance(j, 'request', 'UNDER_REVIEW', `review:${r.requestId}:${opKey}`).journey;
      return { journey: j, eligibility: decision.decision as 'ELIGIBLE' | 'NEEDS_INFO' | 'INELIGIBLE', eligibilityReason: decision.reason ?? null };
    });
    if (decision.decision === 'INELIGIBLE') out = await this.finishTerminal(out, 'DECLINED');
    return out;
  }

  /** Put a named staff member on one visit of the request. Every rule is checked here on the server; the store then claims the time atomically so two dispatchers can never double-book a nurse. */
  async assign(actorSub: string, scope: SiteScope, requestId: string, i: { seq: number; staffId: string; startsAt: string; allowOutsidePreferred?: boolean }, opKey: string): Promise<VisitRecord> {
    await this.staffRole(actorSub, scope, 'DISPATCHER');
    const assignKey = `${requestId}|${opKey}`;
    const replay = await this.d.store.findVisitByAssignKey(scope.siteId, assignKey); if (replay) return replay;
    const rec = await this.staffRequest(scope, requestId);
    if (!this.isOpenJourney(rec.journey) || !rec.open) return fail('REQUEST_CLOSED', 'This request is closed');
    if (rec.eligibility !== 'ELIGIBLE') return fail('NOT_ELIGIBLE_YET', 'The eligibility review must approve the request first', { eligibility: rec.eligibility });
    if (!Number.isInteger(i.seq) || i.seq < 1 || i.seq > rec.visitsTotal) return fail('SEQ_INVALID', 'No such visit in this request', { visits: rec.visitsTotal });
    const startMs = ms(i.startsAt); if (!Number.isFinite(startMs)) return fail('TIME_INVALID', 'Invalid start');
    const startsAt = iso(new Date(startMs)); const endsAt = iso(new Date(startMs + rec.durationMinutes * 60_000));
    if (startMs < this.d.now().getTime() + 30 * 60_000) return fail('TIME_IN_PAST', 'The visit must start in the future');
    if (i.seq === 1 && !i.allowOutsidePreferred && (startMs < ms(rec.preferredFrom) || startMs + rec.durationMinutes * 60_000 > ms(rec.preferredTo))) return fail('OUTSIDE_PREFERRED_WINDOW', 'The first visit must fall inside the requested window', { preferredFrom: rec.preferredFrom, preferredTo: rec.preferredTo });
    const prov = await this.staffProvider(scope, rec.providerId);
    const svc = prov.services.find((s) => s.typeId === rec.typeId); if (!svc) return fail('SERVICE_NOT_FOUND', 'Service not found');
    const staff = await this.d.store.getStaff(rec.providerId, i.staffId); if (!staff || staff.siteScope !== scope.organizationId) return fail('STAFF_NOT_FOUND', 'Staff member not found');
    const can = staffCanTake(staff, { minCredential: svc.minCredential, district: rec.district, startsAt, endsAt });
    if (!can.ok) return fail('STAFF_NOT_ELIGIBLE', 'This staff member cannot take the visit', { reason: (can as { code: string }).code });
    const span = blockSpan(startsAt, endsAt, staff.travelBufferMinutes); const now = iso(this.d.now());
    const v: VisitRecord = {
      visitId: this.d.newId('nsv'), requestId, siteId: scope.siteId, organizationId: scope.organizationId, branchId: scope.branchId, providerId: rec.providerId, seq: i.seq, staffId: staff.staffId, startsAt, endsAt, blockFrom: span.from, blockTo: span.to,
      status: 'ASSIGNED', replacedFrom: null, assignKey, completionKey: null, completedAt: null, actualStartedAt: null, shiftMinutes: null, endKind: null, consumed: false, handover: null, version: 1, createdAt: now, updatedAt: now,
    };
    const claim = await this.d.store.claimVisit(v);
    if (!claim.ok) return fail(claim.reason === 'STAFF_CONFLICT' ? 'STAFF_CONFLICT' : 'SEQ_ALREADY_ASSIGNED', claim.reason === 'STAFF_CONFLICT' ? 'This staff member already has a visit at that time' : 'That visit already has a staff member', { conflictingVisitId: claim.conflictingVisitId });
    await this.d.store.appendEvent({ eventKey: `assign:${requestId}:${opKey}`, siteId: scope.siteId, requestId, visitId: claim.visit.visitId, kind: 'ASSIGNED', actorRef: actorKeyOf('STAFF', actorSub), data: { seq: i.seq, outsidePreferred: !!i.allowOutsidePreferred }, at: now });
    return claim.visit;
  }

  private async nurseVisit(actorSub: string, scope: SiteScope, visitId: string): Promise<{ v: VisitRecord; rec: RequestRecord }> {
    const { staffId } = await this.staffRole(actorSub, scope, 'NURSE');
    const v = await this.d.store.getVisit(scope.siteId, visitId);
    // A visit of another staff member, another branch or another tenant looks exactly like a missing one.
    if (!v || v.organizationId !== scope.organizationId || v.branchId !== scope.branchId || !staffId || v.staffId !== staffId) return fail('VISIT_NOT_FOUND', 'Visit not found');
    return { v, rec: await this.staffRequest(scope, v.requestId) };
  }
  private async visitStep(v: VisitRecord, to: VisitState, opKey: string, kind: string, patch: Partial<VisitRecord> = {}, endKind: VisitRecord['endKind'] = null, consumed = false): Promise<VisitRecord> {
    const cur = (await this.d.store.getVisit(v.siteId, v.visitId))!;
    // A replay of an event that arrives late (phone back online) never moves a visit backwards or sideways; the transition is idempotent by state, the event is only the audit line.
    if (cur.status === to || isStaleReplay(cur.status, to)) return cur;
    const out = await this.endVisit(cur, to, { endKind, consumed, extra: patch });
    await this.d.store.appendEvent({ eventKey: `${kind}:${v.visitId}:${opKey}`, siteId: v.siteId, requestId: v.requestId, visitId: v.visitId, kind, actorRef: 'staff', data: {}, at: iso(this.d.now()) });
    return out;
  }
  async accept(actorSub: string, scope: SiteScope, visitId: string, opKey: string): Promise<VisitRecord> {
    const { v, rec } = await this.nurseVisit(actorSub, scope, visitId);
    if (!this.isOpenJourney(rec.journey)) return fail('REQUEST_CLOSED', 'This request is closed');
    return this.visitStep(v, 'ACCEPTED', opKey, 'ACCEPT');
  }
  async decline(actorSub: string, scope: SiteScope, visitId: string, opKey: string): Promise<VisitRecord> {
    const { v } = await this.nurseVisit(actorSub, scope, visitId);
    return this.visitStep(v, 'DECLINED', opKey, 'DECLINE', {}, 'DECLINED', false);
  }
  async start(actorSub: string, scope: SiteScope, visitId: string, opKey: string, at?: string): Promise<VisitRecord> {
    const { v, rec } = await this.nurseVisit(actorSub, scope, visitId);
    if (!this.isOpenJourney(rec.journey)) return fail('REQUEST_CLOSED', 'This request is closed');
    return this.visitStep(v, 'STARTED', opKey, 'START', { actualStartedAt: at ? iso(new Date(at)) : iso(this.d.now()) });
  }
  /** Complete a visit exactly once. A repeat with the same key, or a second key on a visit that is already complete, returns the stored visit and consumes nothing more. */
  async complete(actorSub: string, scope: SiteScope, visitId: string, i: { completionKey: string; startedAt?: string; endedAt?: string }): Promise<VisitRecord & { duplicate: boolean }> {
    const { v, rec } = await this.nurseVisit(actorSub, scope, visitId);
    if (!i.completionKey || i.completionKey.length > 80) return fail('COMPLETION_KEY_REQUIRED', 'A completion key is required');
    if (v.status === 'COMPLETED') { const dup = v.completionKey !== i.completionKey; if (dup) await this.d.store.appendEvent({ eventKey: `dupcomplete:${v.visitId}:${i.completionKey}`, siteId: v.siteId, requestId: v.requestId, visitId: v.visitId, kind: 'DUPLICATE_COMPLETION', actorRef: 'staff', data: {}, at: iso(this.d.now()) }); return { ...v, duplicate: true }; }
    if (!['ACCEPTED', 'STARTED'].includes(v.status)) return fail('ILLEGAL_TRANSITION', 'That change is not possible now', { from: v.status, to: 'COMPLETED' });
    const sAt = i.startedAt ? ms(i.startedAt) : v.actualStartedAt ? ms(v.actualStartedAt) : ms(v.startsAt); const eAt = i.endedAt ? ms(i.endedAt) : ms(v.endsAt);
    const sched = (ms(v.endsAt) - ms(v.startsAt)) / 60_000;
    if (!Number.isFinite(sAt) || !Number.isFinite(eAt) || eAt <= sAt) return fail('SHIFT_INVALID', 'The visit times are not valid');
    const minutes = Math.round((eAt - sAt) / 60_000);
    if (minutes > sched * 2 + 60 || sAt < ms(v.startsAt) - 60 * 60_000) return fail('SHIFT_INVALID', 'The visit times are not plausible for this booking', { scheduledMinutes: sched });
    const patch: Partial<VisitRecord> = { completionKey: i.completionKey, completedAt: iso(new Date(eAt)), actualStartedAt: iso(new Date(sAt)), shiftMinutes: minutes };
    let done: VisitRecord;
    if (v.status === 'ACCEPTED') await this.endVisit(v, 'STARTED', { endKind: null, consumed: false, extra: { actualStartedAt: iso(new Date(sAt)) } }); // the start was lost with the connection: record it now
    const cur = (await this.d.store.getVisit(v.siteId, v.visitId))!;
    if (cur.status === 'COMPLETED') return { ...cur, duplicate: true };
    done = await this.endVisit(cur, 'COMPLETED', { endKind: null, consumed: true, extra: patch });
    await this.d.store.appendEvent({ eventKey: `complete:${v.visitId}`, siteId: v.siteId, requestId: v.requestId, visitId: v.visitId, kind: 'COMPLETED', actorRef: 'staff', data: { shiftMinutes: minutes }, at: iso(this.d.now()) });
    await this.closeIfDone(rec);
    return { ...done, duplicate: done.completionKey !== i.completionKey };
  }
  private async closeIfDone(rec: RequestRecord): Promise<void> {
    const visits = await this.d.store.listVisits(rec.siteId, rec.requestId);
    const rc = reconcile({ visitsTotal: rec.visitsTotal, totalMinor: rec.quotedTotalMinor, paidMinor: rec.paidMinor, refundedMinor: rec.refundedMinor, visits, closed: false });
    if (rc.remaining === 0) await this.mutate(rec.requestId, rec.siteId, (r) => (r.open ? { open: false } : null));
  }
  /** A visit that did not happen. STAFF_NO_SHOW never uses up a purchased visit; PATIENT_NO_ACCESS follows the provider's published terms. */
  async markMissed(actorSub: string, scope: SiteScope, visitId: string, i: { kind: 'STAFF_NO_SHOW' | 'PATIENT_NO_ACCESS' }, opKey: string): Promise<VisitRecord> {
    const roles = await this.d.staffAuth.rolesOf(actorSub, scope);
    let v: VisitRecord; let rec: RequestRecord;
    if (roles.roles.has('DISPATCHER')) { await this.staffRole(actorSub, scope, 'DISPATCHER'); const got = await this.d.store.getVisit(scope.siteId, visitId); if (!got || got.organizationId !== scope.organizationId || got.branchId !== scope.branchId) return fail('VISIT_NOT_FOUND', 'Visit not found'); v = got; rec = await this.staffRequest(scope, v.requestId); }
    else ({ v, rec } = await this.nurseVisit(actorSub, scope, visitId));
    if (i.kind === 'STAFF_NO_SHOW' && !roles.roles.has('DISPATCHER')) return fail('FORBIDDEN', 'Not allowed');
    const prov = await this.staffProvider(scope, rec.providerId);
    const consumed = i.kind === 'PATIENT_NO_ACCESS' && prov.noShowConsumesVisit;
    const out = await this.visitStep(v, 'MISSED', opKey, 'MISSED', {}, i.kind, consumed);
    if (consumed) await this.closeIfDone(rec);
    return out;
  }
  /** Replace the staff member of an assigned visit. The new person is checked and claimed FIRST; the old one is released only after, so the visit is never left without a claim. */
  async replace(actorSub: string, scope: SiteScope, visitId: string, i: { newStaffId: string; reason: (typeof REPLACE_REASONS)[number]; checklist?: string[]; noteRef?: string | null }, opKey: string): Promise<VisitRecord> {
    await this.staffRole(actorSub, scope, 'DISPATCHER');
    const assignKey = `replace:${visitId}|${opKey}`;
    const again = await this.d.store.findVisitByAssignKey(scope.siteId, assignKey); if (again) return again;
    if (!(REPLACE_REASONS as readonly string[]).includes(i.reason)) return fail('REASON_UNKNOWN', 'Unknown reason', { allowed: REPLACE_REASONS });
    const checklist = (i.checklist ?? []); if (checklist.some((c) => !(HANDOVER_ITEMS as readonly string[]).includes(c))) return fail('HANDOVER_ITEM_UNKNOWN', 'Unknown handover item', { allowed: HANDOVER_ITEMS });
    const old = await this.d.store.getVisit(scope.siteId, visitId);
    if (!old || old.organizationId !== scope.organizationId || old.branchId !== scope.branchId) return fail('VISIT_NOT_FOUND', 'Visit not found');
    if (!['ASSIGNED', 'ACCEPTED'].includes(old.status)) return fail('ILLEGAL_TRANSITION', 'Only a visit that has not started can be replaced', { from: old.status });
    if (old.staffId === i.newStaffId) return fail('SAME_STAFF', 'Choose a different staff member');
    const rec = await this.staffRequest(scope, old.requestId);
    if (!this.isOpenJourney(rec.journey)) return fail('REQUEST_CLOSED', 'This request is closed');
    const prov = await this.staffProvider(scope, rec.providerId);
    const svc = prov.services.find((s) => s.typeId === rec.typeId)!;
    const staff = await this.d.store.getStaff(rec.providerId, i.newStaffId); if (!staff || staff.siteScope !== scope.organizationId) return fail('STAFF_NOT_FOUND', 'Staff member not found');
    const can = staffCanTake(staff, { minCredential: svc.minCredential, district: rec.district, startsAt: old.startsAt, endsAt: old.endsAt });
    if (!can.ok) return fail('STAFF_NOT_ELIGIBLE', 'This staff member cannot take the visit', { reason: (can as { code: string }).code });
    const span = blockSpan(old.startsAt, old.endsAt, staff.travelBufferMinutes); const now = iso(this.d.now());
    // The new claim must not trip over the old visit's own claim on the same sequence: the old one is released through the 'replacing' path of the store.
    const nv: VisitRecord = {
      visitId: this.d.newId('nsv'), requestId: old.requestId, siteId: old.siteId, organizationId: old.organizationId, branchId: old.branchId, providerId: old.providerId, seq: old.seq, staffId: staff.staffId, startsAt: old.startsAt, endsAt: old.endsAt,
      blockFrom: span.from, blockTo: span.to, status: 'ASSIGNED', replacedFrom: old.visitId, assignKey, completionKey: null, completedAt: null, actualStartedAt: null, shiftMinutes: null, endKind: null, consumed: false,
      handover: { checklist, noteRef: i.noteRef ?? null, fromStaffId: old.staffId }, version: 1, createdAt: now, updatedAt: now,
    };
    const claim = await this.d.store.claimVisit(nv, { replacing: old.visitId });
    if (!claim.ok) return fail(claim.reason === 'STAFF_CONFLICT' ? 'STAFF_CONFLICT' : 'SEQ_ALREADY_ASSIGNED', 'The replacement is not free at that time', { conflictingVisitId: claim.conflictingVisitId });
    try { await this.endVisit(old, 'REPLACED', { endKind: 'REPLACED', consumed: false }); }
    catch (e) { await this.endVisit(claim.visit, 'CANCELLED', { endKind: 'DISPATCH_CANCEL', consumed: false }).catch(() => undefined); throw e; }
    await this.d.store.appendEvent({ eventKey: `replace:${visitId}:${opKey}`, siteId: old.siteId, requestId: old.requestId, visitId: claim.visit.visitId, kind: 'REPLACED', actorRef: actorKeyOf('STAFF', actorSub), data: { reason: i.reason, from: old.visitId }, at: now });
    return claim.visit;
  }
  async reconcileRequest(actorSub: string, scope: SiteScope, requestId: string): Promise<Reconciliation> {
    await this.staffRole(actorSub, scope, 'DISPATCHER');
    const rec = await this.staffRequest(scope, requestId);
    return reconcile({ visitsTotal: rec.visitsTotal, totalMinor: rec.quotedTotalMinor, paidMinor: rec.paidMinor, refundedMinor: rec.refundedMinor, visits: await this.d.store.listVisits(rec.siteId, rec.requestId), closed: !this.isOpenJourney(rec.journey) || !rec.open });
  }
  /** Plan the target days of a recurring request (a proposal for the dispatcher; every visit is still assigned and accepted on its own). */
  proposeSchedule(rec: Pick<RequestRecord, 'preferredFrom' | 'visitsTotal' | 'perWeek'>): string[] { return planOccurrences(rec.preferredFrom, rec.visitsTotal, rec.perWeek); }

  /** Sweeper: requests nobody accepted within the expiry window end exactly once (money already paid goes back). */
  async reconcileOpen(limit = 200): Promise<{ checked: number; changed: number; failed: number }> {
    const open = await this.d.store.listOpenRequestsAll(limit); let changed = 0; let failed = 0;
    for (const r of open) { try { const before = r.version; const after = await this.refresh(r); if (after.version !== before) changed++; } catch { failed++; } }
    return { checked: open.length, changed, failed };
  }
}
