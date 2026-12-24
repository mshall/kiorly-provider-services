import { ProviderSiteBookingService, SiteBookingError, type AttributionInput } from '../provider-site-booking/provider-site-booking-public';
import { applyEvent, newJourney, StaffWorklistError, type StaffAction, type StaffRequestRow, type CallContext, type Compensation, type JourneyState, type Quote, type RequestAck, type StatusView } from '../provider-sites/provider-sites-public';
import {
  CLINIC_PRODUCT, MAX_SLOT_OPTIONS, PAGE_SIZE, QUOTE_TTL_MS, actorKeyOf, availableActions, decideClaim, decideTransfer, deriveAxes, earliestOptions, emptyReason, followUpDecision, guestSessionHash,
  isGuestSub, normaliseWindow, parseRef, phoneHash, priceVisit, refOf, slotIsAbsent, syncJourney, usableSlots, validContact, validateDeposit, GUEST_PREFIX,
  type FollowUpDecision, type Ref, type SlotRow,
} from './clinic-site-core';
import { StoreConflict, type BookingSnapshot, type ClinicSiteDeps, type ClinicTarget, type FeeEntry, type ProviderRow, type ReleasedDocument, type SiteBookingRecord, type SiteScope, type StoredQuote } from './clinic-site.ports';
import { providerSiteDraft } from '../i18n/provider-copy';
import { offeringRef } from '../provider-sites/provider-sites-public';

/** A refusal the patient can act on. The adapter turns it into a typed AdapterError; `code` is stable and never carries another tenant's data. */
export class ClinicSiteError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); }
}
const fail = (code: string, message = code, detail?: Record<string, unknown>): never => { throw new ClinicSiteError(code, message, detail); };
const iso = (d: Date): string => d.toISOString();
const text = (en: string | null, ar: string | null): { en?: string; ar?: string } => ({ ...(en ? { en } : {}), ...(ar ? { ar } : {}) });
const TERMINAL = ['DECLINED', 'EXPIRED', 'CANCELLED'];

export interface StatusExtra {
  startsAt: string; endsAt: string; bookingStatus: string; practitionerRef: string; branchRef: string; serviceRef: string;
  source: { channel: string; commercialSource: string }; actions: string[]; documents: ReleasedDocument[]; arrivalNoticedAt: string | null;
  deposit: { required: boolean; amountMinor: number; currency: string; state: string }; disruption: { reason: string; options: string[] } | null;
  rebook: { practitionerRef: string; serviceRef: string; branchRef: string } | null; transferOf: string | null;
}

/**
 * V6-E: the Clinic journey from public catalog to follow-up, expressed over the EXISTING booking system (BookingService holds, confirms, cancels, reschedules and takes deposits through the
 * Clinic calendar). This class owns only what a provider site adds: scope and isolation, server pricing and quotes, direct attribution, the guest identity and its verified claim, the
 * site-side journey record, and the compensations that keep money and slots consistent. Marketplace gates (flags, listing state) stay inside BookingService and are never bypassed here.
 */
export class ClinicSiteService {
  constructor(private readonly d: ClinicSiteDeps, private readonly siteBooking: ProviderSiteBookingService) {}

  // ───────────── scope ─────────────
  private scopeOf(ctx: CallContext): SiteScope { return { siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId }; }
  private async target(ctx: CallContext): Promise<ClinicTarget> {
    const t = await this.d.backend.scope(this.scopeOf(ctx));
    if (!t.clinicIds.length) fail('CLINIC_NOT_CONNECTED', 'No clinic is connected to this site');
    return t;
  }
  private async serving(ctx: CallContext) {
    const f = await this.d.siteFacts(ctx.siteId);
    if (!f || !f.siteServes || !f.canonicalHost) fail('SITE_NOT_SERVING', 'This site is not accepting new bookings');
    return f!;
  }
  private subjectOf(ctx: CallContext): { kind: 'GUEST' | 'PASSPORT'; id: string } {
    const id = ctx.actor.subjectId;
    if (!id) return fail('ACTOR_REQUIRED', 'A guest session or a signed-in patient is required');
    return { kind: ctx.actor.kind === 'GUEST' ? 'GUEST' : 'PASSPORT', id: id! };
  }
  private guestSub(siteId: string, sessionId: string): string { return `${GUEST_PREFIX}${guestSessionHash(siteId, sessionId).slice(0, 32)}`; }

  /** V6 B15: the rows whose practitioner is approved for this organisation or branch. */
  private async affiliated<T extends ProviderRow>(ctx: CallContext, rows: readonly T[]): Promise<T[]> {
    const ref = (p: T) => offeringRef('cl', refOf({ kind: 'PRACTITIONER', providerId: p.providerId }));
    const ok = await this.d.practitioners.approved(this.scopeOf(ctx), rows.map(ref));
    return rows.filter((p) => ok.has(ref(p)));
  }

  // ───────────── catalog ─────────────
  async catalog(ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) {
    const t = await this.target(ctx);
    const cat = (q.category ?? 'practitioners').toLowerCase();
    if (!['practitioners', 'specialties', 'branches', 'services', 'insurance'].includes(cat)) fail('CATEGORY_UNKNOWN', 'Unknown catalog category');
    const rows = (await this.d.backend.listProviders(t, { ...(q.search ? { search: q.search.slice(0, 80) } : {}) })).filter((p) => p.status === 'LIVE');
    const off = Math.max(0, Number.parseInt(q.cursor ?? '0', 10) || 0);
    // only the lists that name a practitioner are narrowed; counts and branches name nobody
    const named = cat === 'practitioners' || cat === 'services' ? await this.affiliated(ctx, rows) : [];
    let items: Array<Record<string, unknown>> = [];
    if (cat === 'practitioners') {
      items = named.map((p) => ({
        kind: 'PRACTITIONER', ref: refOf({ kind: 'PRACTITIONER', providerId: p.providerId }), name: text(p.nameEn, p.nameAr), specialty: p.specialty, languages: p.languages,
        branchRef: refOf({ kind: 'BRANCH', clinicId: p.clinicId }), branchName: text(p.clinicNameEn, p.clinicNameAr), nextSlotAt: p.nextSlotAt,
        services: p.fees.map((f) => this.serviceView(p, f)),
      }));
    } else if (cat === 'services') {
      items = named.flatMap((p) => p.fees.map((f) => ({ ...this.serviceView(p, f), practitionerRef: refOf({ kind: 'PRACTITIONER', providerId: p.providerId }), branchRef: refOf({ kind: 'BRANCH', clinicId: p.clinicId }) })));
    } else if (cat === 'specialties') {
      const m = new Map<string, number>(); for (const p of rows) if (p.specialty) m.set(p.specialty, (m.get(p.specialty) ?? 0) + 1);
      items = [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([code, n]) => ({ kind: 'SPECIALTY', code, practitionerCount: n, earliestRef: refOf({ kind: 'EARLIEST', specialty: code, branch: null, durationMinutes: null }) }));
    } else if (cat === 'branches') {
      const m = new Map<string, ProviderRow[]>(); for (const p of rows) m.set(p.clinicId, [...(m.get(p.clinicId) ?? []), p]);
      items = [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([cid, ps]) => ({ kind: 'BRANCH', ref: refOf({ kind: 'BRANCH', clinicId: cid }), name: text(ps[0]!.clinicNameEn, ps[0]!.clinicNameAr), address: text(ps[0]!.addressEn, ps[0]!.addressAr), practitionerCount: ps.length }));
    } else {
      const m = new Map<string, number>(); for (const p of rows) for (const f of p.fees) for (const i of f.insurers) m.set(i, (m.get(i) ?? 0) + 1);
      // The note follows the site locale already resolved by the site engine (SITE_SERVED_LOCALES gate). fr/es text is MACHINE_DRAFT.
      const note = ctx.locale === 'fr' || ctx.locale === 'es'
        ? providerSiteDraft('insurerNote', ctx.locale) ?? 'Acceptance is confirmed by the clinic at the visit; this is the clinic\'s published list.'
        : 'Acceptance is confirmed by the clinic at the visit; this is the clinic\'s published list.';
      items = [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, n]) => ({ kind: 'INSURER', name, practitionerCount: n, note }));
    }
    const page = items.slice(off, off + PAGE_SIZE);
    return { items: page, nextCursor: off + PAGE_SIZE < items.length ? String(off + PAGE_SIZE) : null };
  }
  private serviceView(p: ProviderRow, f: FeeEntry) {
    return { ref: refOf({ kind: 'SERVICE', providerId: p.providerId, typeId: f.typeId }), name: text(f.nameEn, f.nameAr), priceMinor: f.amountMinor, currency: f.currency, durationMinutes: f.durationMinutes, depositRequired: f.depositRequired && f.depositMinor > 0, insurers: f.insurers };
  }

  async serviceDetail(ctx: CallContext, ref: string): Promise<Record<string, unknown> | null> {
    const r = parseRef(ref); if (!r) return null;
    const t = await this.target(ctx);
    if (r.kind === 'PRACTITIONER' || r.kind === 'SERVICE') {
      const p = await this.d.backend.getProvider(t, r.providerId);
      if (!p || p.status !== 'LIVE' || !(await this.affiliated(ctx, [p])).length) return null;
      if (r.kind === 'PRACTITIONER') return { kind: 'PRACTITIONER', ref, name: text(p.nameEn, p.nameAr), specialty: p.specialty, languages: p.languages, branch: { ref: refOf({ kind: 'BRANCH', clinicId: p.clinicId }), name: text(p.clinicNameEn, p.clinicNameAr), address: text(p.addressEn, p.addressAr) }, services: p.fees.map((f) => this.serviceView(p, f)), cancellationTerms: p.cancellationPolicy };
      const f = p.fees.find((x) => x.typeId === r.typeId); if (!f) return null;
      return { kind: 'SERVICE', ...this.serviceView(p, f), practitionerRef: refOf({ kind: 'PRACTITIONER', providerId: p.providerId }), branchRef: refOf({ kind: 'BRANCH', clinicId: p.clinicId }), followUp: f.followUpWindowDays ? { freeWithinDays: f.followUpWindowDays, appliesTo: 'the same doctor after a completed visit, for signed-in patients' } : null, deposit: f.depositRequired && f.depositMinor > 0 ? { amountMinor: Math.min(f.depositMinor, f.amountMinor), refundRule: 'set by the clinic cancellation policy' } : null, cancellationTerms: p.cancellationPolicy };
    }
    if (r.kind === 'BRANCH') {
      const rows = (await this.d.backend.listProviders(t, { clinicId: r.clinicId })).filter((p) => p.status === 'LIVE');
      if (!rows.length) return null;
      return { kind: 'BRANCH', ref, name: text(rows[0]!.clinicNameEn, rows[0]!.clinicNameAr), address: text(rows[0]!.addressEn, rows[0]!.addressAr), practitionerCount: rows.length };
    }
    return null;
  }

  // ───────────── availability ─────────────
  async resources(ctx: CallContext, q: { serviceRef: string; from: string; to: string }) {
    await this.serving(ctx);
    const t = await this.target(ctx);
    const ref = parseRef(q.serviceRef);
    if (!ref || (ref.kind !== 'SERVICE' && ref.kind !== 'PRACTITIONER' && ref.kind !== 'EARLIEST')) fail('REF_INVALID', 'Unknown service reference');
    const w = normaliseWindow(q.from, q.to, this.d.now());
    if (!w.ok) return fail(w.code, 'Invalid time window');
    const win = w as { ok: true; from: Date; to: Date };
    let providers: ProviderRow[]; let typeOnly: string | null = null; let duration: number | null = null; let branchFilter: string | null = null;
    if (ref!.kind === 'EARLIEST') {
      const e = ref as Extract<Ref, { kind: 'EARLIEST' }>;
      providers = await this.d.backend.listProviders(t, { specialty: e.specialty, ...(e.branch ? { clinicId: e.branch } : {}) });
      duration = e.durationMinutes; branchFilter = e.branch;
    } else {
      const id = (ref as { providerId: string }).providerId;
      const p = await this.d.backend.getProvider(t, id);
      providers = p ? [p] : [];
      if (ref!.kind === 'SERVICE') typeOnly = (ref as Extract<Ref, { kind: 'SERVICE' }>).typeId;
      if (!p) return { options: [], emptyReason: 'NO_AVAILABILITY' as const };
    }
    const live = await this.affiliated(ctx, providers.filter((p) => p.status === 'LIVE'));
    const options: Array<Record<string, unknown> & { startsAt: string; providerId: string }> = [];
    for (const p of live) {
      const abs = await this.d.backend.absences(p, win.from, win.to);
      for (const f of p.fees) {
        if (typeOnly && f.typeId !== typeOnly) continue;
        if (duration && f.durationMinutes !== duration) continue;
        const slots = usableSlots(await this.d.backend.slots(p, f.typeId, win.from, win.to, false), abs, this.d.now(), this.d.leadMinutes);
        for (const s of slots) options.push({ resourceRef: refOf({ kind: 'SLOT', providerId: p.providerId, typeId: f.typeId, startsAt: s.startsAt }), startsAt: s.startsAt, endsAt: s.endsAt, providerId: p.providerId, practitionerRef: refOf({ kind: 'PRACTITIONER', providerId: p.providerId }), practitionerName: text(p.nameEn, p.nameAr), branchRef: refOf({ kind: 'BRANCH', clinicId: p.clinicId }), branchName: text(p.clinicNameEn, p.clinicNameAr), serviceRef: refOf({ kind: 'SERVICE', providerId: p.providerId, typeId: f.typeId }), visitName: text(f.nameEn, f.nameAr), durationMinutes: f.durationMinutes ?? Math.round((Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 60_000), priceMinor: f.amountMinor, currency: f.currency });
      }
    }
    const out = earliestOptions(options, MAX_SLOT_OPTIONS).map(({ providerId: _p, ...o }) => o);
    return { options: out, emptyReason: emptyReason({ optionCount: out.length, providersInScope: providers.length, providersLive: live.length, branchOpen: !(branchFilter && providers.length === 0) }) };
  }

  // ───────────── quote ─────────────
  private async resolveSlot(ctx: CallContext, t: ClinicTarget, slot: Extract<Ref, { kind: 'SLOT' }>): Promise<{ p: ProviderRow; fee: FeeEntry; row: SlotRow }> {
    const p = await this.d.backend.getProvider(t, slot.providerId);
    if (!p) return fail('NOT_FOUND', 'Practitioner not found');
    const prov = p as ProviderRow;
    if (prov.status !== 'LIVE' || !(await this.affiliated(ctx, [prov])).length) return fail('PRACTITIONER_NOT_BOOKABLE', 'This practitioner is not taking bookings right now');
    const fee = prov.fees.find((f) => f.typeId === slot.typeId);
    if (!fee) return fail('SERVICE_NOT_FOUND', 'Visit type not found');
    const start = new Date(slot.startsAt);
    if (start.getTime() < this.d.now().getTime() + this.d.leadMinutes * 60_000) fail('SLOT_TOO_SOON', 'That time is no longer bookable');
    const from = new Date(start.getTime() - 60_000); const to = new Date(start.getTime() + 24 * 3_600_000);
    const abs = await this.d.backend.absences(prov, from, to);
    const fresh = await this.d.backend.slots(prov, slot.typeId, from, to, true);
    const row = fresh.find((s) => Date.parse(s.startsAt) === start.getTime());
    const alternatives = async () => usableSlots(await this.d.backend.slots(prov, slot.typeId, start, new Date(start.getTime() + 7 * 86_400_000), true), abs, this.d.now(), this.d.leadMinutes).slice(0, 3);
    if (row && slotIsAbsent(row, abs)) return fail('DOCTOR_ABSENT', 'The doctor is away at that time', { alternatives: await alternatives() });
    if (!row) return fail('SLOT_UNAVAILABLE', 'That time was just taken', { alternatives: await alternatives() });
    void ctx;
    return { p: prov, fee, row };
  }
  private async follow(ctx: CallContext, p: ProviderRow, fee: FeeEntry, startsAt: string): Promise<FollowUpDecision> {
    const passport = ctx.actor.kind !== 'GUEST' && !!ctx.actor.subjectId;
    const prior = passport ? await this.d.backend.priorVisits(ctx.actor.subjectId!, p) : [];
    return followUpDecision({ windowDays: fee.followUpWindowDays, subjectVerified: passport, prior, clinicId: p.clinicId, clinicianId: p.clinicianId, startsAt });
  }

  async quote(ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }): Promise<Quote & Record<string, unknown>> {
    await this.serving(ctx);
    const t = await this.target(ctx);
    const subj = this.subjectOf(ctx);
    const slot = parseRef(input.resourceRef);
    if (!slot || slot.kind !== 'SLOT') return fail('SLOT_REQUIRED', 'Choose a time first');
    const s = slot as Extract<Ref, { kind: 'SLOT' }>;
    const svc = (input.serviceRefs ?? []).map(parseRef);
    if (svc.length !== 1 || !svc[0]) return fail('REF_INVALID', 'Exactly one service is required');
    const sr = svc[0] as Ref;
    if (sr.kind === 'SERVICE' && (sr.providerId !== s.providerId || sr.typeId !== s.typeId)) fail('SERVICE_SLOT_MISMATCH', 'The time does not belong to that service');
    const { p, fee, row } = await this.resolveSlot(ctx, t, s);
    const follow = await this.follow(ctx, p, fee, row.startsAt);
    const price = priceVisit({ feeMinor: fee.amountMinor, currency: fee.currency, depositRequired: fee.depositRequired, depositMinor: fee.depositMinor }, follow);
    const now = this.d.now();
    const dur = fee.durationMinutes ?? Math.round((Date.parse(row.endsAt) - Date.parse(row.startsAt)) / 60_000);
    const q: StoredQuote = {
      quoteId: this.d.newId('csq'), siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, actorKey: actorKeyOf(subj.kind, subj.id),
      providerId: p.providerId, clinicId: p.clinicId, clinicianId: p.clinicianId, typeId: fee.typeId, startsAt: row.startsAt, endsAt: row.endsAt,
      totalMinor: price.totalMinor, feeMinor: fee.amountMinor, depositMinor: price.depositMinor, depositRequired: price.depositRequired, currency: price.currency, durationMinutes: dur,
      followUpFree: price.freeFollowUp, followUpReason: follow.reason, validUntil: iso(new Date(Math.min(now.getTime() + QUOTE_TTL_MS, Date.parse(row.startsAt)))), createdAt: iso(now),
    };
    await this.d.store.saveQuote(q);
    return {
      quoteId: q.quoteId, total: { amountMinor: q.totalMinor, currency: q.currency }, mandatoryFees: [], durationMinutes: dur, validUntil: q.validUntil, estimate: false, cancellationTerms: p.cancellationPolicy,
      deposit: { required: q.depositRequired, amountMinor: q.depositMinor }, followUp: { free: q.followUpFree, reason: q.followUpReason },
      slot: { startsAt: q.startsAt, endsAt: q.endsAt, practitionerRef: refOf({ kind: 'PRACTITIONER', providerId: p.providerId }), branchRef: refOf({ kind: 'BRANCH', clinicId: p.clinicId }), serviceRef: refOf({ kind: 'SERVICE', providerId: p.providerId, typeId: fee.typeId }) },
    };
  }

  private async loadQuote(ctx: CallContext, quoteId: unknown): Promise<StoredQuote> {
    const subj = this.subjectOf(ctx);
    const q = typeof quoteId === 'string' ? await this.d.store.getQuote(quoteId) : null;
    // Same answer for an unknown quote and another tenant's / another patient's quote: no existence oracle.
    if (!q || q.siteId !== ctx.siteId || q.organizationId !== ctx.organizationId || q.branchId !== ctx.branchId || q.actorKey !== actorKeyOf(subj.kind, subj.id)) return fail('QUOTE_NOT_FOUND', 'Quote not found');
    if (Date.parse(q.validUntil) <= this.d.now().getTime()) fail('QUOTE_EXPIRED', 'The price quote expired; request a new one');
    return q;
  }

  // ───────────── request / confirm ─────────────
  private ackOf(r: SiteBookingRecord, state: RequestAck['state'] = 'RECEIVED'): RequestAck {
    return { requestId: r.requestId, correlationId: r.correlationId, state, expectedResponse: null, paymentRequired: r.quotedDepositRequired, reservationExpiresAt: r.journey.reservation.expiresAt };
  }

  async request(ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }, rel: { transferOf?: string; rebookOf?: string; ownerFrom?: SiteBookingRecord } = {}): Promise<RequestAck> {
    const key = ctx.idempotencyKey ?? fail('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key required');
    const prior = await this.d.store.findByRequestKey(ctx.siteId, key as string);
    if (prior) { if (prior.quoteId !== input.quoteId) fail('IDEMPOTENCY_MISMATCH', 'Key reused with a different quote'); return this.ackOf(prior); }
    await this.serving(ctx);
    const t = await this.target(ctx);
    const subj = this.subjectOf(ctx);
    const quote = await this.loadQuote(ctx, input.quoteId);
    if (input.payload?.consent !== true) fail('CONSENT_REQUIRED', 'Consent to book through Kiorly is required');
    // Everything is decided again now: absence, availability, follow-up and price. The quote only names what the patient saw.
    const { p, fee, row } = await this.resolveSlot(ctx, t, { kind: 'SLOT', providerId: quote.providerId, typeId: quote.typeId, startsAt: quote.startsAt });
    const follow = await this.follow(ctx, p, fee, row.startsAt);
    const price = priceVisit({ feeMinor: fee.amountMinor, currency: fee.currency, depositRequired: fee.depositRequired, depositMinor: fee.depositMinor }, follow);
    const dep = validateDeposit({ depositMinor: quote.depositMinor, depositRequired: quote.depositRequired, currency: quote.currency, totalMinor: quote.totalMinor }, { depositMinor: price.depositMinor, depositRequired: price.depositRequired, currency: price.currency });
    if (price.totalMinor !== quote.totalMinor || !dep.ok) fail(price.totalMinor !== quote.totalMinor || dep.ok ? 'QUOTE_STALE' : (dep as { code: string }).code, 'The price changed; request a new quote', { total: { amountMinor: price.totalMinor, currency: price.currency }, deposit: { required: price.depositRequired, amountMinor: price.depositMinor } });

    let sub: string; let contactPhoneHash: string | null = null; let guestHash: string | null = null;
    if (rel.ownerFrom) {
      // A transfer stays with the same person: the identity, guest session and contact come from the booking being moved, never from new input.
      sub = rel.ownerFrom.ownerSub; guestHash = rel.ownerFrom.guestSessionHash; contactPhoneHash = rel.ownerFrom.contactPhoneHash;
    } else if (subj.kind === 'GUEST') {
      const c = validContact(input.contact);
      if (!c.ok) return fail(c.code, 'Name and a valid phone number are required');
      const ok = c as { ok: true; name: string; phone: string };
      sub = this.guestSub(ctx.siteId, subj.id); guestHash = guestSessionHash(ctx.siteId, subj.id); contactPhoneHash = phoneHash(ctx.siteId, ok.phone);
      await this.d.backend.ensureGuest({ sub, contact: { name: ok.name, phone: ok.phone }, locale: ctx.locale });
    } else sub = subj.id;

    const facts = (await this.d.siteFacts(ctx.siteId))!;
    let hold: BookingSnapshot;
    try {
      hold = await this.d.backend.hold({ sub, p, typeId: fee.typeId, startsAt: row.startsAt, endsAt: row.endsAt, bookingPageSlug: facts.slug });
    } catch (e) {
      // Another request with the same key may have won the race for this very slot: answer with its result instead of a collision.
      const again = await this.d.store.findByRequestKey(ctx.siteId, key as string);
      if (again) return this.ackOf(again);
      throw e;
    }
    const release = async () => { await this.d.backend.releaseHold(sub, hold.bookingId).catch(() => undefined); await this.siteBooking.releaseBooking(hold.bookingId).catch(() => undefined); };
    const dep2 = validateDeposit({ depositMinor: quote.depositMinor, depositRequired: quote.depositRequired, currency: quote.currency, totalMinor: quote.totalMinor }, { depositMinor: hold.depositAmountMinor, depositRequired: hold.depositStatus === 'REQUIRED', currency: hold.currency });
    if (!dep2.ok) { await release(); return fail((dep2 as { code: string }).code, 'The deposit changed; request a new quote', { deposit: { required: hold.depositStatus === 'REQUIRED', amountMinor: hold.depositAmountMinor } }); }

    const entry: AttributionInput['entry'] = { via: 'SITE_HOST', host: facts.canonicalHost!, siteId: ctx.siteId, branchId: ctx.branchId, hostOrigin: facts.hostOrigin };
    let attribution;
    try {
      attribution = (await this.siteBooking.recordBooking({ bookingId: hold.bookingId, clinicianId: p.clinicianId, startsAtIso: row.startsAt, attribution: { entry, untrusted: input.payload?.campaign as Record<string, unknown> | undefined, direct: await this.d.directAgreement(ctx.organizationId), marketplace: null } })).attribution;
    } catch (e) {
      await release();
      if (e instanceof SiteBookingError && e.code === 'SLOT_TAKEN') return fail('SLOT_TAKEN', 'That time was just taken', e.detail);
      throw e;
    }
    const now = this.d.now(); const requestId = this.d.newId('csr');
    const journey = { ...newJourney({ journeyId: requestId, correlationId: ctx.correlationId, siteId: ctx.siteId, product: CLINIC_PRODUCT, paymentRequired: hold.depositStatus === 'REQUIRED', reservationExpiresAt: hold.holdExpiresAt }) };
    const rec: SiteBookingRecord = {
      requestId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, correlationId: ctx.correlationId, requestKey: key as string, quoteId: quote.quoteId,
      bookingId: hold.bookingId, providerId: p.providerId, clinicId: p.clinicId, clinicianId: p.clinicianId, typeId: fee.typeId, startsAt: row.startsAt, endsAt: row.endsAt,
      ownerSub: sub, ownerKind: subj.kind, guestSessionHash: guestHash, contactPhoneHash, journey, channel: attribution.channel, commercialSource: attribution.commercialSource, arrivalNoticedAt: null,
      transferOf: rel.transferOf ?? null, rebookOf: rel.rebookOf ?? null, quotedDepositMinor: quote.depositMinor, quotedDepositRequired: quote.depositRequired, claimedAt: null, version: 1, createdAt: iso(now), updatedAt: iso(now),
    };
    const saved = await this.d.store.createBooking(rec);
    if (!saved.created) { await release(); return this.ackOf(saved.record); }
    return this.ackOf(saved.record);
  }

  async confirm(ctx: CallContext, input: { requestId: string }): Promise<RequestAck> {
    const rec = await this.owned(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const r = rec as SiteBookingRecord;
    const cur = await this.refresh(r);
    if (cur.rec.journey.request === 'EXPIRED' || cur.snap.status === 'EXPIRED') fail('HOLD_EXPIRED', 'The reservation expired', { alternatives: await this.alternativesFor(cur.rec) });
    if (TERMINAL.includes(cur.rec.journey.request)) fail('REQUEST_NOT_ACTIVE', 'This request is no longer active', { request: cur.rec.journey.request });
    if (cur.snap.status !== 'HELD') return this.ackOf(cur.rec, this.stateAck(cur.rec));
    const dep = validateDeposit({ depositMinor: r.quotedDepositMinor, depositRequired: r.quotedDepositRequired, currency: cur.snap.currency, totalMinor: Number.MAX_SAFE_INTEGER }, { depositMinor: cur.snap.depositAmountMinor, depositRequired: cur.snap.depositStatus === 'REQUIRED', currency: cur.snap.currency });
    if (!dep.ok) return fail((dep as { code: string }).code, 'The deposit changed; start again to see the new figure');
    const snap = await this.d.backend.confirm({ sub: r.ownerSub, bookingId: r.bookingId, consent: true });
    const after = await this.refresh(r, snap);
    return this.ackOf(after.rec, this.stateAck(after.rec));
  }
  private stateAck(r: SiteBookingRecord): RequestAck['state'] { return r.journey.request === 'CONFIRMED' ? 'CONFIRMED' : r.journey.request === 'UNDER_REVIEW' ? 'UNDER_REVIEW' : 'RECEIVED'; }
  private async alternativesFor(r: SiteBookingRecord): Promise<SlotRow[]> {
    try {
      const p = await this.d.backend.getProvider({ clinicIds: [r.clinicId] }, r.providerId); if (!p) return [];
      const from = this.d.now(); const to = new Date(from.getTime() + 7 * 86_400_000);
      const abs = await this.d.backend.absences(p, from, to);
      return usableSlots(await this.d.backend.slots(p, r.typeId, from, to, true), abs, from, this.d.leadMinutes).slice(0, 3);
    } catch { return []; }
  }

  // ───────────── ownership and refresh ─────────────
  /** Returns the record only to its owner. Everything else (unknown, other site, other patient, another guest session, a claimed guest booking) is the same null. */
  async owned(ctx: CallContext, requestId: string): Promise<SiteBookingRecord | null> {
    if (typeof requestId !== 'string' || requestId.length > 80) return null;
    const rec = await this.d.store.getBooking(ctx.siteId, requestId);
    if (!rec || rec.organizationId !== ctx.organizationId || rec.branchId !== ctx.branchId) return null;
    const id = ctx.actor.subjectId; if (!id) return null;
    if (ctx.actor.kind === 'GUEST') return rec.ownerKind === 'GUEST' && !rec.claimedAt && rec.guestSessionHash === guestSessionHash(ctx.siteId, id) ? rec : null;
    return rec.ownerKind === 'PASSPORT' && rec.ownerSub === id ? rec : null;
  }

  /** Re-reads the booking system (the authority), maps it onto the journey, runs the compensations it names and stores the result. Safe to call repeatedly and concurrently. */
  async refresh(rec: SiteBookingRecord, known?: BookingSnapshot): Promise<{ rec: SiteBookingRecord; snap: BookingSnapshot; docs: ReleasedDocument[] }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snap = known && attempt === 0 ? known : await this.d.backend.snapshot(rec.bookingId);
      if (!snap) return fail('BOOKING_MISSING', 'The booking is not available');
      const s = snap as BookingSnapshot;
      const now = this.d.now();
      const lapsed = s.status === 'HELD' && !!s.holdExpiresAt && Date.parse(s.holdExpiresAt) <= now.getTime();
      const status = lapsed ? 'EXPIRED' : s.status;
      const docs = rec.ownerKind === 'PASSPORT' && ['COMPLETED', 'CHECKED_IN'].includes(status) ? await this.d.backend.releasedDocuments(rec.ownerSub, s) : [];
      const derived = deriveAxes({ status, depositStatus: s.depositStatus, documentsReleased: docs.length > 0, failureCode: lapsed ? 'HOLD_EXPIRED' : s.failureCode });
      const sync = syncJourney(rec.journey, derived, iso(now), `${s.version}:${status}:${s.depositStatus}:${docs.length}`);
      await this.runCompensations(rec, sync.compensations);
      if (!sync.changed) return { rec, snap: s, docs };
      try {
        const next = await this.d.store.updateBooking(rec.requestId, rec.version, { journey: sync.state as JourneyState });
        return { rec: next, snap: s, docs };
      } catch (e) {
        if (!(e instanceof StoreConflict)) throw e;
        const fresh = await this.d.store.getBooking(rec.siteId, rec.requestId); if (!fresh) throw e;
        rec = fresh; known = undefined;
      }
    }
    return fail('CONCURRENT_UPDATE', 'The booking changed while it was being read; try again');
  }
  private async runCompensations(rec: SiteBookingRecord, comps: Compensation[]): Promise<void> {
    for (const c of comps) {
      if (c.kind === 'RELEASE_RESERVATION') await this.siteBooking.releaseBooking(rec.bookingId);
      else if (c.kind === 'REFUND_REQUIRED') await this.d.backend.refundDeposit(rec.bookingId, c.reason);
      // WITHDRAW_RELEASE: released documents belong to the patient's own vault; the Clinic withdraws them there. Nothing is copied by the site, so nothing to withdraw here.
    }
  }

  // ───────────── staff worklist (V6-B03). The caller has already authorised the staff member for this organisation and branch. ─────────────
  async staffList(siteId: string, organizationId: string, limit: number): Promise<StaffRequestRow[]> {
    const rows = (await this.d.store.listBySite(siteId, limit)).filter((r) => r.organizationId === organizationId);
    return Promise.all(rows.map((r) => this.staffRow(r)));
  }
  async staffGet(siteId: string, organizationId: string, requestId: string): Promise<StaffRequestRow | null> {
    const r = await this.d.store.getBooking(siteId, requestId);
    return r && r.organizationId === organizationId ? this.staffRow(r) : null;
  }
  /** The same refresh the patient's status read uses, so both see one state. */
  private async staffRow(rec: SiteBookingRecord): Promise<StaffRequestRow> {
    let r = rec; let snap: BookingSnapshot | null = null;
    try { const cur = await this.refresh(rec); r = cur.rec; snap = cur.snap; } catch { /* booking system unreachable: show the stored state, offer nothing */ }
    const j = r.journey; const open = !TERMINAL.includes(j.request);
    const held = snap?.status === 'HELD' && open;
    const unpaid = r.quotedDepositRequired && snap?.depositStatus !== 'PAID';
    const actions: StaffAction[] = !held ? [] : [...(j.request === 'RECEIVED' ? ['START_REVIEW' as const] : []), ...(unpaid ? [] : ['CONFIRM' as const]), 'DECLINE'];
    const note = !snap ? 'MAY_BE_STALE' : held && unpaid ? 'DEPOSIT_UNPAID' : snap.status === 'PENDING_CLINIC' ? 'AWAITING_CLINIC' : snap.status === 'CONFIRMED' && open ? 'CANCEL_IN_CLINIC' : null;
    return { requestId: r.requestId, correlationId: r.correlationId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product: 'CLINIC', kind: 'APPOINTMENT', request: j.request, payment: j.payment, fulfillment: j.fulfillment, startsAt: r.startsAt, holdExpiresAt: held ? j.reservation.expiresAt : null, createdAt: r.createdAt, updatedAt: r.updatedAt, actions, note };
  }
  /** CONFIRM and DECLINE go through the existing booking system; a confirmed visit is cancelled in the Clinic calendar (the booking system has no clinic-side cancel for us to call). */
  async staffAct(siteId: string, organizationId: string, requestId: string, action: StaffAction): Promise<void> {
    const row = await this.staffGet(siteId, organizationId, requestId);
    if (!row) throw new StaffWorklistError('REQUEST_NOT_FOUND');
    if (!row.actions.includes(action)) throw new StaffWorklistError('INVALID_TRANSITION');
    const r = (await this.d.store.getBooking(siteId, requestId))!;
    if (action === 'CONFIRM') {
      const snap = await this.d.backend.confirm({ sub: r.ownerSub, bookingId: r.bookingId, consent: true }); // the patient consented when sending the request
      await this.refresh(r, snap);
      return;
    }
    const to = action === 'START_REVIEW' ? 'UNDER_REVIEW' : 'DECLINED';
    const ev = applyEvent(r.journey, { eventId: `${requestId}:staff:${to}`, axis: 'request', to, seq: r.journey.seq.request + 1, at: iso(this.d.now()), correlationId: r.correlationId });
    if (ev.outcome !== 'APPLIED') throw new StaffWorklistError('INVALID_TRANSITION');
    let next: SiteBookingRecord;
    try { next = await this.d.store.updateBooking(requestId, r.version, { journey: ev.state }); }
    catch (e) { if (e instanceof StoreConflict) throw new StaffWorklistError('CONCURRENT_UPDATE'); throw e; }
    if (action === 'DECLINE') {
      // Journey first, so a patient read in between never turns the decline into "cancelled". A failed release lapses with the hold.
      await this.d.backend.releaseHold(next.ownerSub, next.bookingId).catch(() => undefined);
      await this.runCompensations(next, ev.compensations);
    }
  }

  // ───────────── status, cancel ─────────────
  async status(ctx: CallContext, requestId: string): Promise<(StatusView & StatusExtra) | null> {
    const rec = await this.owned(ctx, requestId); if (!rec) return null;
    const { rec: cur, snap, docs } = await this.refresh(rec);
    return this.view(cur, snap, docs);
  }
  private view(r: SiteBookingRecord, snap: BookingSnapshot, docs: ReleasedDocument[]): StatusView & StatusExtra {
    const j = r.journey; const now = iso(this.d.now());
    const dep = snap.depositStatus;
    return {
      requestId: r.requestId, request: j.request, payment: j.payment, fulfillment: j.fulfillment, release: j.release, updatedAt: r.updatedAt,
      startsAt: snap.startsAt, endsAt: snap.endsAt, bookingStatus: snap.status, practitionerRef: refOf({ kind: 'PRACTITIONER', providerId: r.providerId }), branchRef: refOf({ kind: 'BRANCH', clinicId: r.clinicId }), serviceRef: refOf({ kind: 'SERVICE', providerId: r.providerId, typeId: r.typeId }),
      source: { channel: r.channel, commercialSource: r.commercialSource }, actions: availableActions({ status: snap.status, request: j.request, payment: j.payment, fulfillment: j.fulfillment, startsAt: snap.startsAt, now }),
      documents: docs, arrivalNoticedAt: r.arrivalNoticedAt, deposit: { required: r.quotedDepositRequired, amountMinor: snap.depositAmountMinor, currency: snap.currency, state: dep }, disruption: snap.disruption,
      rebook: ['COMPLETED', 'NO_SHOW', 'CANCELLED', 'EXPIRED'].includes(snap.status) ? { practitionerRef: refOf({ kind: 'PRACTITIONER', providerId: r.providerId }), serviceRef: refOf({ kind: 'SERVICE', providerId: r.providerId, typeId: r.typeId }), branchRef: refOf({ kind: 'BRANCH', clinicId: r.clinicId }) } : null,
      transferOf: r.transferOf,
    };
  }
  async cancel(ctx: CallContext, input: { requestId: string; reason?: string }) {
    const rec = await this.owned(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const r = rec as SiteBookingRecord;
    const cur = await this.refresh(r);
    if (TERMINAL.includes(cur.rec.journey.request)) return this.view(cur.rec, cur.snap, cur.docs); // already over: same answer, nothing to undo twice
    const snap = await this.d.backend.cancel({ sub: r.ownerSub, bookingId: r.bookingId, ...(input.reason ? { reason: String(input.reason).slice(0, 200) } : {}) });
    const after = await this.refresh(r, snap);
    return this.view(after.rec, after.snap, after.docs);
  }

  // ───────────── check-in notice, reschedule, transfer ─────────────
  async checkIn(ctx: CallContext, requestId: string) {
    const rec = await this.owned(ctx, requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const r = rec as SiteBookingRecord; const cur = await this.refresh(r);
    if (cur.snap.status !== 'CONFIRMED' && cur.snap.status !== 'CHECKED_IN') fail('CHECK_IN_NOT_AVAILABLE', 'Check-in opens once the appointment is confirmed', { status: cur.snap.status });
    const t = Date.parse(cur.snap.startsAt); const n = this.d.now().getTime();
    if (n < t - 2 * 3_600_000 || n > t + 2 * 3_600_000) fail('CHECK_IN_NOT_OPEN', 'Check-in opens two hours before the visit');
    let rec2 = cur.rec;
    if (!rec2.arrivalNoticedAt) rec2 = await this.d.store.updateBooking(rec2.requestId, rec2.version, { arrivalNoticedAt: iso(this.d.now()) }).catch(async (e) => { if (e instanceof StoreConflict) return (await this.d.store.getBooking(rec2.siteId, rec2.requestId)) ?? rec2; throw e; });
    // The patient's notice is recorded. The check-in itself (fulfillment IN_PROGRESS) is only ever set by the reception/Clinic event; this never fakes it.
    return this.view(rec2, cur.snap, cur.docs);
  }

  async reschedule(ctx: CallContext, input: { requestId: string; quoteId: string }) {
    const rec = await this.owned(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const r = rec as SiteBookingRecord; const q = await this.loadQuote(ctx, input.quoteId);
    const cur = await this.refresh(r);
    if (cur.snap.status !== 'CONFIRMED') fail('RESCHEDULE_NOT_AVAILABLE', 'Only a confirmed appointment can be moved', { status: cur.snap.status });
    if (q.providerId !== r.providerId || q.typeId !== r.typeId) fail('USE_TRANSFER', 'A different doctor, branch or visit type is a transfer, not a reschedule');
    // The new time is checked again (availability, absence) like any other request.
    const { row } = await this.resolveSlot(ctx, await this.target(ctx), { kind: 'SLOT', providerId: q.providerId, typeId: q.typeId, startsAt: q.startsAt });
    // Claim the new time in the cross-channel table first, then move it at the Clinic; if either step fails the old claim is restored so no slot is stranded.
    await this.siteBooking.releaseBooking(r.bookingId);
    const reclaimOld = async () => { await this.siteBooking.recordBooking({ bookingId: r.bookingId, clinicianId: r.clinicianId, startsAtIso: r.startsAt, attribution: await this.reuseAttribution(r) }).catch(() => undefined); };
    try { await this.siteBooking.recordBooking({ bookingId: r.bookingId, clinicianId: r.clinicianId, startsAtIso: row.startsAt, attribution: await this.reuseAttribution(r) }); }
    catch (e) { await reclaimOld(); if (e instanceof SiteBookingError && e.code === 'SLOT_TAKEN') return fail('SLOT_TAKEN', 'That time was just taken'); throw e; }
    let snap: BookingSnapshot;
    try { snap = await this.d.backend.reschedule({ sub: r.ownerSub, bookingId: r.bookingId, startsAt: row.startsAt, endsAt: row.endsAt }); }
    catch (e) { await this.siteBooking.releaseBooking(r.bookingId); await reclaimOld(); throw e; }
    const fresh = (await this.d.store.getBooking(r.siteId, r.requestId)) ?? r;
    const next = await this.d.store.updateBooking(fresh.requestId, fresh.version, { startsAt: row.startsAt, endsAt: row.endsAt });
    const after = await this.refresh(next, snap);
    return this.view(after.rec, after.snap, after.docs);
  }
  private async reuseAttribution(r: SiteBookingRecord): Promise<AttributionInput> {
    const f = await this.d.siteFacts(r.siteId);
    return { entry: { via: 'SITE_HOST', host: f?.canonicalHost ?? 'unknown.invalid', siteId: r.siteId, branchId: r.branchId, hostOrigin: f?.hostOrigin ?? 'INCLUDED' }, direct: await this.d.directAgreement(r.organizationId), marketplace: null };
  }

  /** Move to another branch or doctor of the same site: a fresh reservation (new quote, new checks) first, the old one released only once the new one exists. Attribution and correlation carry over. */
  async transfer(ctx: CallContext, input: { requestId: string; quoteId: string; payload?: Record<string, unknown> }): Promise<RequestAck> {
    const replay = ctx.idempotencyKey ? await this.d.store.findByRequestKey(ctx.siteId, ctx.idempotencyKey) : null;
    if (replay) return this.ackOf(replay);
    const rec = await this.owned(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const r = rec as SiteBookingRecord; const q = await this.loadQuote(ctx, input.quoteId);
    const cur = await this.refresh(r);
    const t = await this.target(ctx);
    const dec = decideTransfer({ organizationId: ctx.organizationId, fromClinicId: r.clinicId, toClinicId: q.clinicId, targetInScope: !!(await this.d.backend.getProvider(t, q.providerId)), sameSite: q.siteId === r.siteId && q.organizationId === r.organizationId, requestState: cur.rec.journey.request, startsAt: cur.snap.startsAt, now: iso(this.d.now()), minNoticeMinutes: this.d.transferNoticeMinutes });
    if (!dec.ok) return fail((dec as { code: string }).code, 'This appointment cannot be moved to that branch');
    const ack = await this.request({ ...ctx, correlationId: r.correlationId }, { quoteId: q.quoteId, ...(input.payload ? { payload: input.payload } : {}) }, { transferOf: r.requestId, ownerFrom: r });
    await this.cancel(ctx, { requestId: r.requestId, reason: 'BRANCH_TRANSFER' });
    return ack;
  }

  // ───────────── payment, handoff ─────────────
  async paymentReference(ctx: CallContext, input: { requestId: string }) {
    const rec = await this.owned(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const r = rec as SiteBookingRecord; const cur = await this.refresh(r);
    if (cur.snap.depositStatus !== 'REQUIRED') fail('NO_DEPOSIT_DUE', 'No deposit is due');
    if (!['PENDING_CLINIC', 'CONFIRMED'].includes(cur.snap.status)) fail('BOOKING_NOT_PAYABLE', 'This booking can no longer be paid', { status: cur.snap.status });
    const c = await this.d.backend.depositCheckout({ sub: r.ownerSub, bookingId: r.bookingId });
    return { reference: c.reference, expiresAt: c.expiresAt, provider: 'kiorly-pay' };
  }

  async portalHandoff(ctx: CallContext, input: { requestId?: string }) {
    const facts = await this.d.siteFacts(ctx.siteId);
    const passport = ctx.actor.kind !== 'GUEST' && ctx.actor.subjectId ? ctx.actor.subjectId : null;
    let returnPath = '/patient';
    if (input.requestId) {
      const rec = await this.owned(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'Request not found');
      returnPath = `/patient/appointments/${(rec as SiteBookingRecord).requestId}`;
    }
    const intent = passport ? 'PORTAL' : 'SIGN_IN';
    const out = await this.siteBooking.issueHandoff({ siteId: ctx.siteId, intent, returnPath, facts: { siteServes: !!facts?.siteServes, canonicalHost: facts?.canonicalHost ?? null, callerSub: passport } });
    if (!out.ok) return fail(out.code, 'The portal link could not be issued');
    const ok = out as Extract<typeof out, { ok: true }>;
    return { url: ok.url, expiresAt: ok.record.expiresAt.toISOString(), audience: { siteId: ctx.siteId, branchId: ctx.branchId } };
  }

  // ───────────── guest claim ─────────────
  /** Called by the trusted portal after the patient proved their phone. Never by the public site. */
  async claimGuest(i: { siteId: string; organizationId: string; requestId: string; claimant: { sub: string; verifiedPhone: string | null; phoneVerified: boolean } }): Promise<{ claimed: number }> {
    const rec = await this.d.store.getBooking(i.siteId, i.requestId);
    if (!rec || rec.organizationId !== i.organizationId) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const dec = decideClaim({ ownerKind: rec.ownerKind, contactPhoneHash: rec.contactPhoneHash, siteId: rec.siteId, claimedAt: rec.claimedAt, claimant: i.claimant });
    if (!dec.ok) return fail((dec as { code: string }).code, 'The booking cannot be claimed');
    const moved = await this.d.backend.claimGuest(rec.ownerSub, i.claimant.sub);
    let n = 0;
    for (const b of await this.d.store.listByOwner(rec.siteId, rec.ownerSub)) {
      await this.d.store.updateBooking(b.requestId, b.version, { ownerSub: i.claimant.sub, ownerKind: 'PASSPORT', claimedAt: iso(this.d.now()), guestSessionHash: null }).then(() => { n++; }).catch((e) => { if (!(e instanceof StoreConflict)) throw e; });
    }
    return { claimed: Math.max(n, moved) };
  }

  /** Sweeper: brings open journeys in line with the booking system (late payments, expiries, reception check-ins and cancellations) and runs their compensations once. */
  async reconcile(limit = 200): Promise<{ checked: number; changed: number; failed: number }> {
    const open = await this.d.store.listOpen(limit); let changed = 0; let failed = 0;
    for (const r of open) {
      try { const before = r.version; const after = await this.refresh(r); if (after.rec.version !== before) changed++; } catch { failed++; }
    }
    return { checked: open.length, changed, failed };
  }
}
export { isGuestSub };
