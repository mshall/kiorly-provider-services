import { DIRECT_SOURCE, ProviderSiteBookingService, SiteBookingError } from '../provider-site-booking/provider-site-booking-public';
import { applyEvent, expireIfDue, newJourney, StaffWorklistError, type StaffAction, type StaffRequestRow, type Axis, type CallContext, type Compensation, type I18nText, type JourneyState, type Quote, type RequestAck, type StatusView } from '../provider-sites/provider-sites-public';
import { offeringRef } from '../provider-sites/provider-sites-public';
import {
  HOLD_TTL_MS, MAX_SLOT_OPTIONS, QUOTE_TTL_MS, REF_RE, URGENT_NOTICE, actorKeyOf, checkSchedule, decodeSlotRef, depositOnCancel, encodeSlotRef, findSlots, mediaDecision, phoneHash, validContact,
  type MediaAsset,
} from './dental-site-core';
import {
  DentalBackendError, DentalStoreConflict,
  type AppointmentSnap, type DentalBackend, type DentalService, type DentalSiteDeps, type DentalTarget, type FacilityFacts, type SiteRequestRecord, type SiteScope, type StoredQuote,
} from './dental-site.ports';

/** A refusal the patient can act on. The adapter turns it into a typed AdapterError; `code` is stable and never carries another tenant's data. */
export class DentalSiteError extends Error { constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); } }
const fail = (code: string, message = code, detail?: Record<string, unknown>): never => { throw new DentalSiteError(code, message, detail); };
const TERMINAL = ['DECLINED', 'EXPIRED', 'CANCELLED'];
const pick = (t: I18nText | null | undefined, locale: string): string | null => (t ? (t as Record<string, string | undefined>)[locale] ?? t.en ?? Object.values(t)[0] ?? null : null);

export interface DentalStatusDetail {
  kind: string; serviceRef: string; branchRef: string; practitionerRef: string | null; startsAt: string | null; endsAt: string | null;
  depositMinor: number; depositRetainedMinor: number; currency: string; actions: string[];
  /** Urgent requests only: the receipt is not an appointment and not a promise of immediate care. */
  urgent: null | { receipt: 'REQUEST_RECEIVED'; guaranteedImmediateCare: false; emergencyAdvice: string; triageState: 'WAITING' | 'SCHEDULED' | 'DECLINED' };
  source: { channel: string; commercialSource: string };
}
export type AckWithNotice = RequestAck & { kind: string; urgent: null | { receipt: 'REQUEST_RECEIVED'; guaranteedImmediateCare: false; emergencyAdvice: string } };

/**
 * V6-H: the Dental journey from public page to private plan, over the practice system behind DentalBackend (one calendar, one ledger; nothing parallel).
 * This class owns what a provider site adds: scope and isolation, server pricing and quotes, the site-side journey record, direct attribution, and the compensations that keep
 * slots and money consistent when requests are cancelled, expire, or a late payment arrives.
 */
export class DentalSiteService {
  constructor(private readonly d: DentalSiteDeps, private readonly siteBooking: ProviderSiteBookingService) {}

  // ───────────── scope ─────────────
  private scopeOf(ctx: Pick<CallContext, 'siteId' | 'organizationId' | 'branchId'>): SiteScope { return { siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId }; }
  async target(ctx: Pick<CallContext, 'siteId' | 'organizationId' | 'branchId'>): Promise<{ t: DentalTarget; branches: string[] }> {
    const t = await this.d.backend.scope(this.scopeOf(ctx));
    if (!t) return fail('PRACTICE_NOT_CONNECTED', 'No dental practice is connected to this site');
    // A branch site shows its own branch only; an organisation site shows the branches the practice lists for it. Never "all by default".
    const branches = ctx.branchId ? t.branchIds.filter((b) => b === ctx.branchId) : t.branchIds;
    if (!branches.length) return fail('NO_BRANCH', 'No branch is available for this site');
    return { t, branches };
  }
  private async serving(ctx: CallContext) {
    const f = await this.d.siteFacts(ctx.siteId);
    if (!f || !f.siteServes || !f.canonicalHost) fail('SITE_NOT_SERVING', 'This site is not accepting new requests');
    return f!;
  }
  private owner(ctx: CallContext): { key: string; kind: 'GUEST' | 'PASSPORT'; sub: string | null } {
    const key = actorKeyOf(ctx.siteId, ctx.actor);
    if (!key) return fail('ACTOR_REQUIRED', 'A guest session or a signed-in patient is required');
    return { key: key!, kind: ctx.actor.kind === 'GUEST' ? 'GUEST' : 'PASSPORT', sub: ctx.actor.kind === 'GUEST' ? null : ctx.actor.subjectId ?? null };
  }
  private async facts(t: DentalTarget): Promise<FacilityFacts> { return this.d.backend.facility(t); }
  private publicServices(f: FacilityFacts, branches: string[]): DentalService[] { return f.services.filter((s) => s.publicListed && s.branchIds.some((b) => branches.includes(b))); }

  /** V6 B15: of these practitioner refs, the ones approved for this organisation or branch. */
  private async affiliated(ctx: CallContext, t: DentalTarget, refs: readonly string[]): Promise<ReadonlySet<string>> {
    const by = new Map(refs.map((r) => [offeringRef('dn', 'PRACTITIONER', t.orgRef, r), r]));
    return new Set([...(await this.d.practitioners.approved(this.scopeOf(ctx), [...by.keys()]))].map((k) => by.get(k)!));
  }

  // ───────────── public content ─────────────
  async publishableMedia(organizationId: string, ids: readonly string[], branches: readonly string[]): Promise<Map<string, MediaAsset>> {
    const out = new Map<string, MediaAsset>();
    for (const a of await this.d.store.listAssets(organizationId, ids)) if ((a.branchId === null || branches.includes(a.branchId)) && mediaDecision(a, this.d.now()).publishable) out.set(a.assetId, a);
    return out;
  }

  async catalog(ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) {
    const { t, branches } = await this.target(ctx);
    const f = await this.facts(t);
    const cat = (q.category ?? 'services').toLowerCase();
    const loc = ctx.locale; const search = q.search?.toLowerCase().slice(0, 80);
    let items: Array<Record<string, unknown>> = [];
    const listed = f.team.filter((p) => p.credentialVerified && p.listedPublicly && p.branchIds.some((b) => branches.includes(b)));
    const approved = cat === 'team' ? await this.affiliated(ctx, t, listed.map((p) => p.practitionerRef)) : new Set<string>();
    if (cat === 'services') {
      items = this.publicServices(f, branches).filter((s) => !search || (pick(s.label, loc) ?? '').toLowerCase().includes(search)).map((s) => this.serviceView(s, loc));
    } else if (cat === 'team') {
      const team = listed.filter((p) => approved.has(p.practitionerRef));
      const photos = await this.publishableMedia(ctx.organizationId, team.map((p) => p.photoAssetId).filter((x): x is string => !!x), branches);
      items = team.map((p) => ({ kind: 'PRACTITIONER', ref: p.practitionerRef, name: p.name, role: p.role, specialties: p.specialties, languages: p.languages, branchRefs: p.branchIds.filter((b) => branches.includes(b)), photo: p.photoAssetId && photos.has(p.photoAssetId) ? { mediaId: p.photoAssetId } : null }));
    } else if (cat === 'specialties') {
      const m = new Map<string, number>(); for (const p of f.team) if (p.credentialVerified && p.listedPublicly && p.branchIds.some((b) => branches.includes(b))) for (const s of p.specialties) m.set(s, (m.get(s) ?? 0) + 1);
      items = [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([code, n]) => ({ kind: 'SPECIALTY', code, practitionerCount: n }));
    } else if (cat === 'branches') {
      items = f.branches.filter((b) => branches.includes(b.branchId)).map((b) => ({ kind: 'BRANCH', ref: b.branchId, name: b.name, address: b.address }));
    } else if (cat === 'payment') {
      items = f.paymentOptions.map((p) => ({ kind: 'PAYMENT_OPTION', code: p.code, label: p.label, note: p.note }));
    } else if (cat === 'plans') {
      items = [{ kind: 'PLAN_POLICY', plansAfterExamination: f.planPolicy.plansAfterExamination, instalmentsAvailable: f.planPolicy.instalmentsAvailable, depositPolicy: f.planPolicy.depositPolicy, revisionPolicy: f.planPolicy.revisionPolicy }];
    } else if (cat === 'feedback') {
      // Only feedback from a completed visit, already moderated and visible; the label is first name and initial, never a full name.
      const rows = (await this.d.backend.feedback(t)).filter((x) => x.verified && x.state === 'VISIBLE');
      const avg = rows.length ? Math.round((rows.reduce((a, r) => a + r.rating, 0) / rows.length) * 10) / 10 : null;
      items = [{ kind: 'FEEDBACK_SUMMARY', count: rows.length, average: avg }, ...rows.map((r) => ({ kind: 'FEEDBACK', rating: r.rating, text: r.text, authorLabel: r.authorLabel, at: r.at, verified: true }))];
    } else if (cat === 'media') {
      const ids = [...f.facilityAssetIds];
      const ok = await this.publishableMedia(ctx.organizationId, ids, branches);
      items = ids.filter((id) => ok.has(id)).map((id) => ({ kind: 'FACILITY_IMAGE', mediaId: id }));
    } else if (cat === 'before_after') {
      // Before/after pairs: each asset must pass the publication decision right now (current right, approved review, not withdrawn).
      const all = (await this.d.store.listAssets(ctx.organizationId)).filter((a) => a.kind === 'BEFORE_AFTER' && (a.branchId === null || branches.includes(a.branchId)));
      items = all.filter((a) => mediaDecision(a, this.d.now()).publishable).map((a) => ({ kind: 'BEFORE_AFTER', mediaId: a.assetId }));
    } else return fail('CATEGORY_UNKNOWN', 'Unknown catalog category');
    const off = Math.max(0, Number.parseInt(q.cursor ?? '0', 10) || 0); const PAGE = 50;
    return { items: items.slice(off, off + PAGE), nextCursor: off + PAGE < items.length ? String(off + PAGE) : null };
  }
  private serviceView(s: DentalService, loc: string): Record<string, unknown> {
    return {
      kind: 'SERVICE', ref: s.serviceRef, serviceKind: s.kind, name: s.label, priceMinor: s.priceMinor, currency: s.currency, durationMinutes: s.durationMinutes, depositMinor: s.depositMinor,
      bookableOnline: s.bookableOnline && !s.paused, paused: s.paused, acceptMode: s.acceptMode, insurers: s.insurers, branchRefs: s.branchIds, cancellation: pick(s.cancellationText, loc),
      ...(s.kind === 'URGENT_REQUEST' ? { urgentNotice: { ...URGENT_NOTICE } } : {}),
    };
  }
  async serviceDetail(ctx: CallContext, ref: string): Promise<Record<string, unknown> | null> {
    if (!REF_RE.test(ref)) return null;
    const { t, branches } = await this.target(ctx);
    const s = this.publicServices(await this.facts(t), branches).find((x) => x.serviceRef === ref);
    return s ? { ...this.serviceView(s, ctx.locale), preparation: s.preparation } : null;
  }

  // ───────────── availability ─────────────
  async resources(ctx: CallContext, q: { serviceRef: string; from: string; to: string }) {
    await this.serving(ctx);
    const { t, branches } = await this.target(ctx);
    if (!REF_RE.test(q.serviceRef)) return fail('REF_INVALID', 'Unknown service reference');
    const svc = this.publicServices(await this.facts(t), branches).find((s) => s.serviceRef === q.serviceRef);
    if (!svc) return fail('SERVICE_NOT_FOUND', 'Unknown service');
    if (svc.paused) return { options: [], emptyReason: 'SERVICE_PAUSED' as const };
    if (svc.kind === 'URGENT_REQUEST' || svc.kind === 'TREATMENT_SESSION' || !svc.bookableOnline || !svc.durationMinutes) return fail('NOT_SCHEDULABLE_ONLINE', 'This service has no online time slots');
    const w = this.window(q.from, q.to);
    const need = { durationMinutes: svc.durationMinutes, specialty: svc.specialty, chairCapabilities: svc.chairCapabilities, equipmentKinds: svc.equipmentKinds };
    const out: Array<Record<string, unknown> & { startsAt: string }> = []; let anyOpen = false;
    for (const b of branches.filter((x) => svc.branchIds.includes(x))) {
      const w0 = await this.d.backend.resources(t, b, w.from, w.to);
      const r = findSlots(w0, need, w.from, w.to, this.d.now(), this.d.leadMinutes, {}, MAX_SLOT_OPTIONS);
      if (r.emptyReason !== 'BRANCH_CLOSED') anyOpen = true;
      // The patient sees a time, a clinician and a branch. Chair and equipment stay inside; they are picked again, together, when the request is made.
      for (const o of r.options) out.push({ slotRef: encodeSlotRef({ branchId: b, serviceRef: svc.serviceRef, clinicianId: o.clinicianId, start: o.start }), startsAt: o.start, endsAt: o.end, branchRef: b, practitionerRef: o.clinicianId, durationMinutes: svc.durationMinutes });
    }
    out.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const shown = await this.affiliated(ctx, t, [...new Set(out.map((o) => o.practitionerRef as string))]);
    // the time stays bookable, but an unapproved clinician is not named on it
    const options = out.slice(0, MAX_SLOT_OPTIONS).map((o) => (shown.has(o.practitionerRef as string) ? o : { ...o, practitionerRef: null }));
    return { options, emptyReason: options.length ? ('NONE' as const) : anyOpen ? ('NO_AVAILABILITY' as const) : ('BRANCH_CLOSED' as const) };
  }
  private window(from: string, to: string): { from: Date; to: Date } {
    const f = new Date(from), e = new Date(to);
    if (!Number.isFinite(f.getTime()) || !Number.isFinite(e.getTime()) || e <= f) return fail('WINDOW_INVALID', 'Invalid time window');
    if (e.getTime() - f.getTime() > 14 * 24 * 3600_000) return fail('WINDOW_TOO_LARGE', 'Ask for at most 14 days at a time');
    return { from: f, to: e };
  }

  // ───────────── quote ─────────────
  async quote(ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }): Promise<Quote> {
    await this.serving(ctx);
    const o = this.owner(ctx);
    const { t, branches } = await this.target(ctx);
    if (!Array.isArray(input.serviceRefs) || input.serviceRefs.length !== 1 || !REF_RE.test(String(input.serviceRefs[0]))) return fail('ONE_SERVICE_PER_QUOTE', 'Quote one service at a time');
    const svc = this.publicServices(await this.facts(t), branches).find((s) => s.serviceRef === input.serviceRefs[0]);
    if (!svc) return fail('SERVICE_NOT_FOUND', 'Unknown service');
    if (svc.paused) return fail('SERVICE_PAUSED', 'This service is paused');
    if (svc.kind === 'TREATMENT_SESSION' || (!svc.bookableOnline && svc.kind !== 'URGENT_REQUEST')) return fail('NOT_BOOKABLE_ONLINE', 'Treatment sessions are scheduled by the clinic from your plan');
    const now = this.d.now();
    const base = { quoteId: this.d.newId('dq'), siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, actorKey: o.key, kind: svc.kind, serviceRef: svc.serviceRef, currency: svc.currency, acceptMode: svc.acceptMode, cancellationCutoffHours: svc.cancellationCutoffHours, validUntil: new Date(now.getTime() + QUOTE_TTL_MS).toISOString(), createdAt: now.toISOString() };
    let stored: StoredQuote;
    if (svc.kind === 'URGENT_REQUEST') {
      const ref = input.resourceRef ?? (branches.length === 1 ? `branch:${branches[0]}` : '');
      const b = ref.startsWith('branch:') ? ref.slice(7) : '';
      if (!branches.includes(b) || !svc.branchIds.includes(b)) return fail('BRANCH_REQUIRED', 'Choose one of this practice\'s branches');
      stored = { ...base, targetBranchId: b, clinicianId: null, chairId: null, equipmentIds: [], startsAt: null, endsAt: null, durationMinutes: null, totalMinor: svc.priceMinor, depositMinor: 0 };
    } else {
      const slot = decodeSlotRef(input.resourceRef);
      if (!slot || slot.serviceRef !== svc.serviceRef) return fail('SLOT_REF_INVALID', 'Choose a time first');
      if (!branches.includes(slot.branchId) || !svc.branchIds.includes(slot.branchId)) return fail('BRANCH_NOT_ALLOWED', 'That branch is not part of this site');
      if (svc.kind === 'FOLLOW_UP') {
        if (o.kind !== 'PASSPORT' || !o.sub) return fail('FOLLOW_UP_REQUIRES_SIGN_IN', 'Sign in to book a follow-up visit');
        const pr = await this.d.backend.patientRef(t, o.sub);
        if (!pr || !(await this.d.backend.followUpEligible(t, pr, svc.serviceRef))) return fail('FOLLOW_UP_NOT_ELIGIBLE', 'A follow-up needs a completed visit with this practice');
      }
      const dur = svc.durationMinutes as number;
      const w0 = await this.d.backend.resources(t, slot.branchId, new Date(Date.parse(slot.start) - 6 * 3600_000), new Date(Date.parse(slot.start) + dur * 60_000 + 6 * 3600_000));
      const dec = checkSchedule(w0, { start: slot.start, need: { durationMinutes: dur, specialty: svc.specialty, chairCapabilities: svc.chairCapabilities, equipmentKinds: svc.equipmentKinds }, now, leadMinutes: this.d.leadMinutes, pinClinicianId: slot.clinicianId });
      if (!dec.ok) return fail('SLOT_NOT_AVAILABLE', 'That time is no longer available', { conflicts: dec.conflicts });
      stored = { ...base, targetBranchId: slot.branchId, clinicianId: dec.assignment.clinicianId, chairId: dec.assignment.chairId, equipmentIds: dec.assignment.equipmentIds, startsAt: dec.start, endsAt: dec.end, durationMinutes: dur, totalMinor: svc.priceMinor, depositMinor: svc.depositMinor };
    }
    await this.d.store.saveQuote(stored);
    return { quoteId: stored.quoteId, total: { amountMinor: stored.totalMinor, currency: stored.currency }, mandatoryFees: [], durationMinutes: stored.durationMinutes, validUntil: stored.validUntil, estimate: svc.kind === 'URGENT_REQUEST', cancellationTerms: pick(svc.cancellationText, ctx.locale) };
  }

  // ───────────── request ─────────────
  private ackOf(r: SiteRequestRecord): AckWithNotice {
    const j = r.journey;
    const urgent = r.kind === 'URGENT_REQUEST' ? { receipt: URGENT_NOTICE.receipt, guaranteedImmediateCare: URGENT_NOTICE.guaranteedImmediateCare, emergencyAdvice: URGENT_NOTICE.emergencyAdvice } : null;
    return {
      requestId: r.requestId, correlationId: r.correlationId, state: j.request === 'CONFIRMED' ? 'CONFIRMED' : j.request === 'UNDER_REVIEW' || (r.acceptMode === 'REQUEST' && r.kind !== 'URGENT_REQUEST') ? 'UNDER_REVIEW' : 'RECEIVED',
      expectedResponse: r.kind === 'URGENT_REQUEST' ? URGENT_NOTICE.expectedResponse : r.acceptMode === 'REQUEST' ? 'CLINIC_REVIEW' : null,
      paymentRequired: r.depositMinor > 0 && j.payment !== 'PAID' && j.payment !== 'NOT_REQUIRED', reservationExpiresAt: j.reservation.held ? j.reservation.expiresAt : null, kind: r.kind, urgent,
    };
  }

  async request(ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }): Promise<AckWithNotice> {
    const facts = await this.serving(ctx);
    const o = this.owner(ctx);
    const key = ctx.idempotencyKey; if (!key) return fail('IDEMPOTENCY_KEY_REQUIRED', 'A request needs an idempotency key');
    const prior = await this.d.store.findByRequestKey(ctx.siteId, key!);
    if (prior) { if (prior.quoteId !== input.quoteId || prior.ownerKey !== o.key) return fail('IDEMPOTENCY_MISMATCH', 'This key was used for a different request'); return this.ackOf(prior); }
    const q = await this.d.store.getQuote(String(input.quoteId));
    // A quote from another site, branch or actor is "not found": no oracle.
    if (!q || q.siteId !== ctx.siteId || q.organizationId !== ctx.organizationId || q.branchId !== ctx.branchId || q.actorKey !== o.key) return fail('QUOTE_NOT_FOUND', 'Quote not found');
    const now = this.d.now();
    if (Date.parse(q.validUntil) <= now.getTime()) return fail('QUOTE_EXPIRED', 'The quote expired; ask for a new one');
    const { t, branches } = await this.target(ctx);
    if (!branches.includes(q.targetBranchId)) return fail('BRANCH_NOT_ALLOWED', 'That branch is not part of this site');
    const c = validContact(input.contact);
    if (!c.ok) return fail('CONTACT_INVALID', 'A name and a phone number are needed');
    const contact = c as { ok: true; name: string; phone: string };
    const svc = (await this.facts(t)).services.find((s) => s.serviceRef === q.serviceRef);
    if (!svc || svc.paused) return fail('SERVICE_NOT_AVAILABLE', 'This service is not available now');
    // The price is the server's, again: a quote older than a price change is refused rather than honoured silently.
    if (svc.priceMinor !== q.totalMinor || svc.depositMinor !== q.depositMinor) return fail('PRICE_CHANGED', 'The price changed; ask for a new quote', { currentPriceMinor: svc.priceMinor });
    const requestId = this.d.newId('dr'); const correlationId = ctx.correlationId;
    const ownerRef = o.key;
    let appointmentRef: string | null = null; let triageRef: string | null = null; let holdExpires: string | null = null; let attribution: { channel: string; commercialSource: string } = { channel: facts.hostOrigin === 'CUSTOM' ? 'DIRECT_CUSTOM_DOMAIN' : 'DIRECT_SUBDOMAIN', commercialSource: DIRECT_SOURCE };
    if (q.kind === 'URGENT_REQUEST') {
      triageRef = (await this.d.backend.submitUrgent(t, { requestKey: `${ctx.siteId}:${key}`, branchId: q.targetBranchId, serviceRef: q.serviceRef, contact: { name: contact.name, phone: contact.phone }, ownerRef })).triageRef;
    } else {
      try {
        const snap = await this.d.backend.hold(t, { requestKey: `${ctx.siteId}:${key}`, branchId: q.targetBranchId, serviceRef: q.serviceRef, clinicianId: q.clinicianId!, chairId: q.chairId!, equipmentIds: q.equipmentIds, start: q.startsAt!, end: q.endsAt!, ownerRef, holdMinutes: HOLD_TTL_MS / 60_000, contact: { name: contact.name, phone: contact.phone } });
        appointmentRef = snap.appointmentRef; holdExpires = snap.holdExpiresAt ?? new Date(now.getTime() + HOLD_TTL_MS).toISOString();
        // Second guard across ALL entry points (this site, a custom domain, the legacy link, the Marketplace): one live claim per clinician and start. Attribution is written once, as direct.
        try {
          attribution = (await this.siteBooking.recordBooking({ bookingId: snap.appointmentRef, clinicianId: q.clinicianId!, startsAtIso: q.startsAt!, attribution: { entry: { via: 'SITE_HOST', host: facts.canonicalHost!, siteId: ctx.siteId, branchId: ctx.branchId, hostOrigin: facts.hostOrigin }, direct: await this.d.directAgreement(ctx.organizationId), marketplace: null } })).attribution;
        } catch (e2) { await this.d.backend.cancel(t, snap.appointmentRef, 'SLOT_CLAIM_LOST').catch(() => undefined); if (e2 instanceof SiteBookingError && e2.code === 'SLOT_TAKEN') throw new DentalBackendError('SLOT_TAKEN', 'slot claimed by another channel'); throw e2; }
      } catch (e) {
        // The desk or another channel took the chair, the clinician or the equipment between quote and request: say so, and nothing is held.
        if (e instanceof DentalBackendError && e.code === 'SLOT_TAKEN') return fail('SLOT_TAKEN', 'That time was just taken', e.detail);
        throw e;
      }
    }
    const paymentRequired = q.kind !== 'URGENT_REQUEST' && q.depositMinor > 0;
    let journey = newJourney({ journeyId: requestId, correlationId, siteId: ctx.siteId, product: 'DENTAL', paymentRequired, reservationExpiresAt: holdExpires });
    if (q.kind !== 'URGENT_REQUEST' && q.acceptMode === 'REQUEST') journey = applyEvent(journey, { eventId: `${requestId}:review`, axis: 'request', to: 'UNDER_REVIEW', seq: 1, at: now.toISOString(), correlationId }).state;
    const rec: SiteRequestRecord = {
      requestId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, correlationId, requestKey: key!, quoteId: q.quoteId, kind: q.kind, serviceRef: q.serviceRef, targetBranchId: q.targetBranchId,
      appointmentRef, triageRef, clinicianId: q.clinicianId, startsAt: q.startsAt, endsAt: q.endsAt, ownerKey: o.key, ownerKind: o.kind, contactPhoneHash: phoneHash(ctx.siteId, contact.phone), journey, acceptMode: q.acceptMode, channel: attribution.channel, commercialSource: attribution.commercialSource,
      depositMinor: q.depositMinor, currency: q.currency, depositRetainedMinor: 0, cancellationCutoffHours: q.cancellationCutoffHours, version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString(),
    };
    const { record, created } = await this.d.store.createRequest(rec);
    if (!created && appointmentRef && appointmentRef !== record.appointmentRef) await this.d.backend.cancel(t, appointmentRef, 'DUPLICATE_REQUEST').catch(() => undefined);
    return this.ackOf(record);
  }

  // ───────────── record access ─────────────
  private async owned(ctx: CallContext, requestId: string): Promise<SiteRequestRecord | null> {
    const o = this.owner(ctx);
    const r = await this.d.store.getRequest(ctx.siteId, String(requestId));
    // Another site, branch or owner answers exactly like an unknown id.
    if (!r || r.organizationId !== ctx.organizationId || r.branchId !== ctx.branchId || r.ownerKey !== o.key) return null;
    return r;
  }
  /** Apply one event with a few optimistic retries. Persists the journey and returns the NEW compensations (each emitted once). */
  private async step(siteId: string, requestId: string, ev: { eventId: string; axis: Axis; to: string; seq?: number }, patch: Partial<SiteRequestRecord> = {}): Promise<{ rec: SiteRequestRecord; compensations: Compensation[]; outcome: string }> {
    for (let i = 0; i < 4; i++) {
      const cur = await this.d.store.getRequest(siteId, requestId); if (!cur) return fail('REQUEST_NOT_FOUND', 'Request not found');
      const seq = ev.seq ?? cur.journey.seq[ev.axis] + 1;
      const r = applyEvent(cur.journey, { eventId: ev.eventId, axis: ev.axis, to: ev.to, seq, at: this.d.now().toISOString(), correlationId: cur.correlationId });
      try {
        const rec = await this.d.store.updateRequest(requestId, cur.version, { journey: r.state, ...patch, updatedAt: this.d.now().toISOString() });
        return { rec, compensations: r.compensations, outcome: r.outcome };
      } catch (e) { if (!(e instanceof DentalStoreConflict)) throw e; }
    }
    return fail('CONFLICT', 'The request changed; try again');
  }

  private async runCompensations(rec: SiteRequestRecord, comps: Compensation[], cause: 'CANCEL' | 'EXPIRE' | 'LATE_PAYMENT' | 'DECLINE'): Promise<SiteRequestRecord> {
    if (!comps.length) return rec;
    const t = await this.d.backend.scope({ siteId: rec.siteId, organizationId: rec.organizationId, branchId: rec.branchId });
    if (!t || !rec.appointmentRef) return rec;
    let cur = rec;
    for (const c of comps) {
      if (c.kind === 'RELEASE_RESERVATION') { await this.d.backend.cancel(t, rec.appointmentRef, cause); await this.siteBooking.releaseBooking(rec.appointmentRef).catch(() => undefined); }
      if (c.kind === 'REFUND_REQUIRED') {
        // A cancellation follows the practice's published cut-off; a payment that arrives after the request ended is always returned in full.
        const snap = await this.d.backend.appointment(t, rec.appointmentRef);
        const paid = snap?.depositPaidMinor ?? rec.depositMinor;
        const d = cause === 'CANCEL' ? depositOnCancel({ depositPaidMinor: paid, startsAt: rec.startsAt ?? this.d.now().toISOString(), cancelAt: this.d.now(), cutoffHours: rec.cancellationCutoffHours }) : { refundMinor: paid, retainedMinor: 0 };
        if (d.retainedMinor > 0) { cur = (await this.d.store.updateRequest(cur.requestId, (await this.d.store.getRequest(cur.siteId, cur.requestId))!.version, { depositRetainedMinor: d.retainedMinor })); continue; }
        if (d.refundMinor > 0) {
          await this.d.backend.refundDeposit(t, rec.appointmentRef, d.refundMinor, `${cause}:${rec.requestId}`);
          cur = (await this.step(rec.siteId, rec.requestId, { eventId: `${rec.requestId}:refund-pending`, axis: 'payment', to: 'REFUND_PENDING' })).rec;
          cur = (await this.step(rec.siteId, rec.requestId, { eventId: `${rec.requestId}:refunded`, axis: 'payment', to: 'REFUNDED' })).rec;
        }
      }
    }
    return cur;
  }

  // ───────────── confirm / cancel / status ─────────────
  async confirm(ctx: CallContext, input: { requestId: string }): Promise<AckWithNotice> {
    await this.serving(ctx);
    let r = await this.owned(ctx, input.requestId); if (!r) return fail('REQUEST_NOT_FOUND', 'Request not found');
    r = await this.syncExpiry(r);
    if (r.kind === 'URGENT_REQUEST') return fail('URGENT_NOT_CONFIRMABLE', 'An urgent request is confirmed only when the practice schedules you');
    if (r.journey.request === 'CONFIRMED') return this.ackOf(r);
    if (TERMINAL.includes(r.journey.request)) return fail('REQUEST_ENDED', 'This request has ended');
    if (r.acceptMode === 'REQUEST') return fail('AWAITING_PRACTICE_REVIEW', 'The practice reviews this request before it is confirmed');
    if (r.journey.payment === 'PENDING' || r.journey.payment === 'AUTHORIZED' || r.journey.payment === 'FAILED') return fail('DEPOSIT_REQUIRED', 'The deposit is not paid yet');
    const t = (await this.target(ctx)).t;
    await this.d.backend.confirm(t, r.appointmentRef!);
    const s = await this.step(r.siteId, r.requestId, { eventId: `${r.requestId}:confirm`, axis: 'request', to: 'CONFIRMED' }, {});
    return this.ackOf(s.rec);
  }

  async cancel(ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView & { detail: DentalStatusDetail }> {
    const r0 = await this.owned(ctx, input.requestId); if (!r0) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (TERMINAL.includes(r0.journey.request)) return this.status(ctx, r0.requestId) as Promise<StatusView & { detail: DentalStatusDetail }>;
    const s = await this.step(r0.siteId, r0.requestId, { eventId: `${r0.requestId}:cancel`, axis: 'request', to: 'CANCELLED' });
    const t = (await this.target(ctx)).t;
    if (r0.kind === 'URGENT_REQUEST') return this.viewOf(s.rec);
    // Release the appointment, then settle the deposit by the practice's cut-off (returned early, kept late).
    if (r0.appointmentRef) { await this.d.backend.cancel(t, r0.appointmentRef, input.reason?.slice(0, 120) ?? 'PATIENT_CANCELLED'); await this.siteBooking.releaseBooking(r0.appointmentRef).catch(() => undefined); }
    const rec = await this.runCompensations(s.rec, s.compensations.filter((c) => c.kind !== 'RELEASE_RESERVATION'), 'CANCEL');
    return this.viewOf(rec);
  }

  private async syncExpiry(r: SiteRequestRecord): Promise<SiteRequestRecord> {
    const e = expireIfDue(r.journey, this.d.now(), `${r.requestId}:expire`, r.journey.seq.request + 1);
    if (e.outcome !== 'APPLIED') return r;
    const rec = await this.d.store.updateRequest(r.requestId, r.version, { journey: e.state, updatedAt: this.d.now().toISOString() });
    return this.runCompensations(rec, e.compensations, 'EXPIRE');
  }

  async status(ctx: CallContext, requestId: string): Promise<(StatusView & { detail: DentalStatusDetail }) | null> {
    let r = await this.owned(ctx, requestId); if (!r) return null;
    r = await this.syncExpiry(r);
    return this.viewOf(r);
  }
  private viewOf(r: SiteRequestRecord): StatusView & { detail: DentalStatusDetail } {
    const j = r.journey; const urgent = r.kind === 'URGENT_REQUEST';
    const actions: string[] = [];
    if (!TERMINAL.includes(j.request)) actions.push('CANCEL');
    if (!urgent && j.request === 'RECEIVED' && r.acceptMode === 'INSTANT') actions.push(r.depositMinor > 0 && j.payment !== 'PAID' ? 'PAY_DEPOSIT' : 'CONFIRM');
    return {
      requestId: r.requestId, request: j.request, payment: j.payment, fulfillment: j.fulfillment, release: j.release, updatedAt: r.updatedAt,
      detail: {
        kind: r.kind, serviceRef: r.serviceRef, branchRef: r.targetBranchId, practitionerRef: r.clinicianId, startsAt: r.startsAt, endsAt: r.endsAt, depositMinor: r.depositMinor, depositRetainedMinor: r.depositRetainedMinor, currency: r.currency, actions,
        urgent: urgent ? { receipt: URGENT_NOTICE.receipt, guaranteedImmediateCare: URGENT_NOTICE.guaranteedImmediateCare, emergencyAdvice: URGENT_NOTICE.emergencyAdvice, triageState: j.request === 'CONFIRMED' ? 'SCHEDULED' : j.request === 'DECLINED' ? 'DECLINED' : 'WAITING' } : null,
        source: { channel: r.channel, commercialSource: r.commercialSource },
      },
    };
  }

  async paymentReference(ctx: CallContext, input: { requestId: string }) {
    await this.serving(ctx);
    const r = await this.owned(ctx, input.requestId); if (!r) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (r.kind === 'URGENT_REQUEST' || r.depositMinor <= 0 || !r.appointmentRef) return fail('NO_DEPOSIT', 'No deposit is required');
    if (TERMINAL.includes(r.journey.request)) return fail('REQUEST_ENDED', 'This request has ended');
    if (r.journey.payment === 'PAID') return fail('ALREADY_PAID', 'The deposit is already paid');
    const t = (await this.target(ctx)).t;
    return this.d.backend.depositCheckout(t, { appointmentRef: r.appointmentRef, amountMinor: r.depositMinor, ownerRef: r.ownerKey });
  }

  async portalHandoff(ctx: CallContext, input: { requestId?: string }) {
    const facts = await this.d.siteFacts(ctx.siteId);
    const passport = ctx.actor.kind !== 'GUEST' && ctx.actor.subjectId ? ctx.actor.subjectId : null;
    let returnPath = '/patient';
    if (input.requestId) { const r = await this.owned(ctx, input.requestId); if (!r) return fail('REQUEST_NOT_FOUND', 'Request not found'); returnPath = `/patient/dental/${r.requestId}`; }
    const out = await this.siteBooking.issueHandoff({ siteId: ctx.siteId, intent: passport ? 'PORTAL' : 'SIGN_IN', returnPath, facts: { siteServes: !!facts?.siteServes, canonicalHost: facts?.canonicalHost ?? null, callerSub: passport } });
    if (!out.ok) return fail(out.code, 'The portal link could not be issued');
    const ok = out as Extract<typeof out, { ok: true }>;
    return { url: ok.url, expiresAt: ok.record.expiresAt.toISOString(), audience: { siteId: ctx.siteId, branchId: ctx.branchId } };
  }

  // ───────────── events from the payment provider and the practice (idempotent, order-independent) ─────────────
  /** Provider callback. Replays are ignored, a lower sequence is stale, a payment after the request ended is returned in full exactly once. */
  // ───────────── staff worklist (V6-B03). The caller has already authorised the staff member for this organisation and branch. ─────────────
  async staffList(siteId: string, organizationId: string, limit: number): Promise<StaffRequestRow[]> {
    const rows = (await this.d.store.listBySite(siteId, limit)).filter((r) => r.organizationId === organizationId);
    return Promise.all(rows.map((r) => this.staffRow(r)));
  }
  async staffGet(siteId: string, organizationId: string, requestId: string): Promise<StaffRequestRow | null> {
    const r = await this.d.store.getRequest(siteId, requestId);
    return r && r.organizationId === organizationId ? this.staffRow(r) : null;
  }
  private async staffRow(rec: SiteRequestRecord): Promise<StaffRequestRow> {
    let r = rec; let stale = false;
    try { r = await this.syncExpiry(rec); } catch { stale = true; }
    const j = r.journey; const urgent = r.kind === 'URGENT_REQUEST'; const waiting = j.request === 'RECEIVED' || j.request === 'UNDER_REVIEW';
    const unpaid = ['PENDING', 'AUTHORIZED', 'FAILED'].includes(j.payment);
    const actions: StaffAction[] = stale ? [] : waiting
      ? [...(j.request === 'RECEIVED' ? ['START_REVIEW' as const] : []), ...(!urgent && r.appointmentRef && !unpaid ? ['CONFIRM' as const] : []), 'DECLINE']
      : j.request === 'CONFIRMED' && j.fulfillment === 'NOT_STARTED' ? ['CANCEL'] : [];
    return { requestId: r.requestId, correlationId: r.correlationId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product: 'DENTAL', kind: r.kind, request: j.request, payment: j.payment, fulfillment: j.fulfillment, startsAt: r.startsAt, holdExpiresAt: waiting ? j.reservation.expiresAt : null, createdAt: r.createdAt, updatedAt: r.updatedAt, actions, note: stale ? 'MAY_BE_STALE' : waiting && unpaid ? 'DEPOSIT_UNPAID' : null };
  }
  async staffAct(siteId: string, organizationId: string, requestId: string, action: StaffAction): Promise<void> {
    const row = await this.staffGet(siteId, organizationId, requestId);
    if (!row) throw new StaffWorklistError('REQUEST_NOT_FOUND');
    if (!row.actions.includes(action)) throw new StaffWorklistError('INVALID_TRANSITION');
    const r = (await this.d.store.getRequest(siteId, requestId))!;
    const scope = { siteId, organizationId, branchId: r.branchId };
    const to = ({ START_REVIEW: 'UNDER_REVIEW', CONFIRM: 'CONFIRMED', DECLINE: 'DECLINED', CANCEL: 'CANCELLED' } as const)[action];
    // The practice calendar is confirmed BEFORE the patient is told so; it is released AFTER the request is closed, so a concurrent read cannot revive it.
    if (action === 'CONFIRM') await this.d.backend.confirm((await this.target(scope)).t, r.appointmentRef!);
    const s = await this.step(siteId, requestId, { eventId: `${requestId}:staff:${to}`, axis: 'request', to });
    if (s.outcome !== 'APPLIED') throw new StaffWorklistError('INVALID_TRANSITION');
    if ((action === 'DECLINE' || action === 'CANCEL') && r.appointmentRef) {
      await this.d.backend.cancel((await this.target(scope)).t, r.appointmentRef, action === 'DECLINE' ? 'PRACTICE_DECLINED' : 'PRACTICE_CANCELLED');
      await this.siteBooking.releaseBooking(r.appointmentRef).catch(() => undefined);
      // The practice ended it, so any deposit goes back in full (never the patient cut-off rule).
      await this.runCompensations(s.rec, s.compensations.filter((c) => c.kind !== 'RELEASE_RESERVATION'), 'DECLINE');
    }
  }

  async onPaymentEvent(e: { eventId: string; requestId: string; siteId: string; status: 'CAPTURED' | 'FAILED'; seq: number }): Promise<{ outcome: string }> {
    const r0 = await this.d.store.getRequest(e.siteId, e.requestId); if (!r0) return { outcome: 'UNKNOWN_REQUEST' };
    const s = await this.step(e.siteId, e.requestId, { eventId: e.eventId, axis: 'payment', to: e.status === 'CAPTURED' ? 'PAID' : 'FAILED', seq: e.seq });
    if (s.outcome === 'APPLIED' && e.status === 'CAPTURED') await this.runCompensations(s.rec, s.compensations, 'LATE_PAYMENT');
    return { outcome: s.outcome };
  }
  /** The practice's own decisions: accepted, declined, scheduled from triage, completed, missed. */
  async onPracticeEvent(e: { eventId: string; requestId: string; siteId: string; kind: 'ACCEPTED' | 'DECLINED' | 'TRIAGED' | 'SCHEDULED' | 'COMPLETED'; seq: number }): Promise<{ outcome: string }> {
    const r0 = await this.d.store.getRequest(e.siteId, e.requestId); if (!r0) return { outcome: 'UNKNOWN_REQUEST' };
    const map: Record<typeof e.kind, { axis: Axis; to: string }> = { ACCEPTED: { axis: 'request', to: 'CONFIRMED' }, SCHEDULED: { axis: 'request', to: 'CONFIRMED' }, DECLINED: { axis: 'request', to: 'DECLINED' }, TRIAGED: { axis: 'request', to: 'UNDER_REVIEW' }, COMPLETED: { axis: 'fulfillment', to: 'COMPLETED' } };
    const m = map[e.kind];
    const s = await this.step(e.siteId, e.requestId, { eventId: e.eventId, axis: m.axis, to: m.to, seq: e.seq });
    if (s.outcome === 'APPLIED' && e.kind === 'DECLINED') await this.runCompensations(s.rec, s.compensations, 'DECLINE');
    return { outcome: s.outcome };
  }
  /** Finish what a crash or a slow dependency left open: expire lapsed holds and retry media purges. Safe to run on any schedule. */
  async reconcile(): Promise<{ expired: number }> {
    let expired = 0;
    for (const r of await this.d.store.listOpen(200)) { const before = r.journey.request; const after = await this.syncExpiry(r); if (before !== after.journey.request) expired++; }
    return { expired };
  }
  /** For the adapter: the snapshot of the appointment behind a request (tenant checked by the caller through `owned`). */
  async snapshot(ctx: CallContext, requestId: string): Promise<AppointmentSnap | null> {
    const r = await this.owned(ctx, requestId); if (!r?.appointmentRef) return null;
    return this.d.backend.appointment((await this.target(ctx)).t, r.appointmentRef);
  }
  journeyOf(r: SiteRequestRecord): JourneyState { return r.journey; }
}
export type { DentalBackend };
