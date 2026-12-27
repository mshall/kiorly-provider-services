import { randomBytes, randomUUID } from 'node:crypto';
import { StaffWorklistError, type StaffAction, type StaffRequestRow, applyEvent, expireIfDue, newJourney, type CallContext, type Compensation, type JourneyState } from '../provider-sites/provider-sites-public';
import {
  applyRadiologyEvent, chooseFallback, checkDocument, checkViewerUrl, clampShareHours, confirmGate, decideShareAccess, documentsRequired, eligibleExams, emptyReason, machineUsable, mayDecideCheck, newRadiologyState, planSlots, publicExam, reassign, requiredChecks,
  resolveEffectiveScope, RadiologySiteError, routeChecks, shareTokenHash, verifyStudyMatch,
  type CheckKind, type DeviceClass, type DocumentKind, type EffectiveScope, type ExamType, type InsuranceState, type ModalityClass, type PatientAnswers, type RadiologyAxis, type Reservation, type ShareGrant, type SlotOption, type StaffMember, type StudyFacts,
} from './radiology-site-core';
import {
  CentreUnavailableError, type CentreLink, type CentreScope, type DocumentRecord, type FlagPort, type IncidentRecord, type PaymentReferencePort, type QuoteRecord, type RadiologyCentrePort, type RadiologySiteStore, type RequestRecord, type ScannerPort, type VaultPort,
} from './radiology-site.ports';

export const RADIOLOGY_PORTAL_FLAG = 'radiology.passport_portal_v1';
export const HOLD_MINUTES = 30; export const QUOTE_MINUTES = 30; export const HANDOFF_MINUTES = 5;
export const TERMINAL_REQUEST = new Set(['DECLINED', 'EXPIRED', 'CANCELLED']);
export interface StaffPrincipal { sub: string; organizationId: string; branchIds: readonly string[] }
export interface HandoffPort { issuePortal(i: { siteId: string; returnPath: string; callerSub: string }): Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; code: string }> }
export interface RadiologySiteDeps {
  store: RadiologySiteStore; centre: RadiologyCentrePort; payments: PaymentReferencePort; flags: FlagPort; scanner: ScannerPort; vault: VaultPort; handoff: HandoffPort;
  viewerOrigins: readonly string[]; now?: () => Date; newId?: () => string;
}
export interface RadiologyStatus {
  requestId: string; request: string; payment: string; fulfillment: string; release: string; updatedAt: string; correlationId: string;
  radiology: { review: string; appointment: string; examination: string; interpretation: string; insurance: InsuranceState; reportVersion: number };
  checks: Array<{ kind: CheckKind; status: string }>; documentsOutstanding: DocumentKind[];
  appointment: { startsAt: string; endsAt: string; branchId: string; modality: ModalityClass } | null; holdExpiresAt: string | null;
  images: { available: boolean; reason: 'NOT_RELEASED' | 'AVAILABLE' | 'UNAVAILABLE' };
  needsAttention: 'NONE' | 'RESCHEDULE_NEEDED' | 'INSURANCE_PENDING' | 'INSURANCE_DENIED' | 'DOCUMENTS_NEEDED' | 'NO_QUALIFIED_STAFF_ROSTERED';
  scope: { mode: string; brandingSource: string; financialEntity: string };
}
const fail = (code: string, message: string, detail?: Record<string, unknown>): never => { throw new RadiologySiteError(code, message, detail); };
const addMin = (d: Date, m: number): string => new Date(d.getTime() + m * 60_000).toISOString();
const nextSeq = (cur: number, supplied?: number): number => (supplied ?? cur + 1);
const subjectKeyOf = (a: CallContext['actor']): string => { if (!a.subjectId) return fail('IDENTITY_REQUIRED', 'a guest session or a signed-in subject is required'); return `${a.kind === 'DELEGATE' ? 'delegate' : a.kind === 'GUEST' ? 'guest' : 'sub'}:${a.subjectId}`; };

/**
 * V6-I radiology provider-site service. Owns the request journey (seven separate statuses), the staff checks, the reservation lifecycle, documents, viewer handoff and
 * sharing for BOTH operating modes. The centre (RIS/PACS) owns exams, images and reports; money moves only through the existing payment path (reference only here).
 */
export class RadiologySiteService {
  private readonly now: () => Date; private readonly newId: () => string;
  constructor(private readonly d: RadiologySiteDeps) { this.now = d.now ?? (() => new Date()); this.newId = d.newId ?? (() => randomUUID()); }

  // ───────────────────────── scope ─────────────────────────
  async linkCentre(l: CentreLink): Promise<void> { await this.d.store.saveCentreLink(l); }
  private async scopeOf(ctx: Pick<CallContext, 'siteId' | 'organizationId' | 'branchId'>): Promise<{ scope: CentreScope; link: CentreLink }> {
    const link = await this.d.store.centreLink(ctx.siteId);
    if (!link || !link.active || link.organizationId !== ctx.organizationId) return fail('CENTRE_NOT_LINKED', 'this site has no active radiology centre');
    if (ctx.branchId && link.branchId && ctx.branchId !== link.branchId) return fail('SCOPE_MISMATCH', 'branch does not match the linked centre');
    return { scope: { siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: link.branchId ?? ctx.branchId, facilityId: link.facilityId }, link };
  }
  /** Effective branding, staffing, permissions and financial scope for this site. Independent centre and internal department each resolve to their OWN. */
  async effectiveScope(ctx: Pick<CallContext, 'siteId' | 'organizationId' | 'branchId'>): Promise<EffectiveScope> {
    const { scope, link } = await this.scopeOf(ctx);
    const p = await this.centre(() => this.d.centre.profile(scope));
    if (p.organizationId !== ctx.organizationId || p.mode !== link.mode) return fail('SCOPE_MISMATCH', 'the centre profile does not match the link');
    return resolveEffectiveScope(p);
  }
  private async centre<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof CentreUnavailableError) return fail(e.code, e.capability ? `the centre does not offer ${e.capability} yet` : 'the centre could not be reached; try again', { retryable: e.code === 'CENTRE_UNREACHABLE', ...(e.capability ? { capability: e.capability } : {}) });
      throw e;
    }
  }
  private branchFor(ctx: Pick<CallContext, 'branchId'>, link: CentreLink, wanted: string | undefined, exam: ExamType): string {
    const fixed = ctx.branchId ?? link.branchId;
    if (fixed) { if (wanted && wanted !== fixed) return fail('SCOPE_MISMATCH', 'branch is fixed by the site'); if (!exam.branchIds.includes(fixed)) return fail('EXAM_NOT_AT_BRANCH', 'this examination is not offered at the branch'); return fixed; }
    if (!wanted) { if (exam.branchIds.length === 1) return exam.branchIds[0]; return fail('BRANCH_REQUIRED', 'choose a branch'); }
    if (!exam.branchIds.includes(wanted)) return fail('EXAM_NOT_AT_BRANCH', 'this examination is not offered at that branch');
    return wanted;
  }
  private async examOf(scope: CentreScope, ctx: Pick<CallContext, 'branchId'>, ref: string): Promise<ExamType> {
    const e = eligibleExams(await this.centre(() => this.d.centre.exams(scope)), ctx.branchId ?? scope.branchId).find((x) => x.examRef === ref);
    return e ?? fail('EXAM_NOT_FOUND', 'examination not offered');
  }

  // ───────────────────────── public read ─────────────────────────
  async catalog(ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) {
    const { scope } = await this.scopeOf(ctx);
    const [exams, res] = await Promise.all([this.centre(() => this.d.centre.exams(scope)), this.centre(() => this.d.centre.equipment(scope))]);
    const now = this.now(); const s = q.search?.trim().toLowerCase();
    const items = eligibleExams(exams, ctx.branchId ?? scope.branchId).filter((e) => (!q.category || e.modality === q.category) && (!s || e.code.toLowerCase().includes(s) || Object.values(e.name).some((n) => n?.toLowerCase().includes(s))))
      .sort((a, b) => a.examRef.localeCompare(b.examRef)).map((e) => publicExam(e, res.equipment, res.downtime, now));
    const start = q.cursor ? Number(q.cursor) : 0; if (!Number.isInteger(start) || start < 0) return fail('CURSOR_INVALID', 'bad cursor');
    const page = items.slice(start, start + 50);
    return { items: page as unknown as Array<Record<string, unknown>>, nextCursor: start + 50 < items.length ? String(start + 50) : null };
  }
  async serviceDetail(ctx: CallContext, ref: string) {
    const { scope } = await this.scopeOf(ctx);
    const e = eligibleExams(await this.centre(() => this.d.centre.exams(scope)), ctx.branchId ?? scope.branchId).find((x) => x.examRef === ref);
    if (!e) return null;
    const res = await this.centre(() => this.d.centre.equipment(scope));
    const eff = await this.effectiveScope(ctx);
    return { ...publicExam(e, res.equipment, res.downtime, this.now()), centre: { displayName: eff.branding.displayName, logoRef: eff.branding.logoRef, mode: eff.mode } } as unknown as Record<string, unknown>;
  }
  private async plan(scope: CentreScope, link: CentreLink, exam: ExamType, branchId: string, from: string, to: string, extra: { excludeEquipmentIds?: string[]; excludeStaffIds?: string[]; ignoreRequestId?: string } = {}) {
    const [res, roster, bookings] = await Promise.all([this.centre(() => this.d.centre.equipment(scope)), this.centre(() => this.d.centre.roster(scope)), this.centre(() => this.d.centre.bookings(scope, from, to))]);
    const base = { exam, branchId, equipment: res.equipment, rooms: res.rooms, downtime: res.downtime, bookings: bookings.filter((b) => b.bookingId !== extra.ignoreRequestId), roster, staffBusy: [], organizationId: link.organizationId, now: this.now(), openingHours: res.openingHours };
    return { options: planSlots({ ...base, from, to, ...(extra.excludeEquipmentIds ? { excludeEquipmentIds: extra.excludeEquipmentIds } : {}), ...(extra.excludeStaffIds ? { excludeStaffIds: extra.excludeStaffIds } : {}) }), base };
  }
  async resources(ctx: CallContext, q: { serviceRef: string; from: string; to: string; branchId?: string }) {
    const { scope, link } = await this.scopeOf(ctx); const exam = await this.examOf(scope, ctx, q.serviceRef); const branchId = this.branchFor(ctx, link, q.branchId, exam);
    if (!(Date.parse(q.from) < Date.parse(q.to)) || Date.parse(q.to) - Date.parse(q.from) > 31 * 86_400_000) return fail('WINDOW_INVALID', 'from must be before to, at most 31 days');
    const { options, base } = await this.plan(scope, link, exam, branchId, q.from, q.to);
    const reason = emptyReason({ exam, branchId, equipment: base.equipment, downtime: base.downtime, now: base.now, openingHours: base.openingHours }, options);
    // The public list shows time, branch and modality only: machine, room and staff identities stay on the server (the request re-derives them).
    return { options: options.map((o) => ({ slotRef: o.slotRef, startsAt: o.startsAt, endsAt: o.endsAt, branchId: o.branchId, modality: o.modality })), emptyReason: reason };
  }

  // ───────────────────────── quote ─────────────────────────
  async quote(ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string; payer?: string; branchId?: string }) {
    const { scope, link } = await this.scopeOf(ctx);
    if (input.serviceRefs.length !== 1) return fail('SINGLE_EXAM_ONLY', 'quote one examination at a time');
    const exam = await this.examOf(scope, ctx, input.serviceRefs[0]); const branchId = this.branchFor(ctx, link, input.branchId, exam);
    const payer = input.payer === 'INSURANCE' ? 'INSURANCE' : input.payer === undefined || input.payer === 'SELF_PAY' ? 'SELF_PAY' : fail('PAYER_INVALID', 'payer must be SELF_PAY or INSURANCE');
    if (payer === 'SELF_PAY' && exam.priceBasis === 'INSURANCE_ONLY') return fail('PAYER_NOT_ACCEPTED', 'this examination is covered through insurance only');
    if (payer === 'INSURANCE' && exam.insurance.accepted.length === 0) return fail('PAYER_NOT_ACCEPTED', 'insurance is not accepted for this examination');
    const eff = await this.effectiveScope(ctx); const now = this.now();
    // Server-side price. FIXED is final; FROM is a starting price (estimate); QUOTE_ON_REVIEW and insurance have no amount until review or at the centre.
    const amountMinor = payer === 'SELF_PAY' && (exam.priceBasis === 'FIXED' || exam.priceBasis === 'FROM') ? (exam.priceMinor ?? 0) : 0;
    const estimate = !(payer === 'SELF_PAY' && exam.priceBasis === 'FIXED');
    const quoteId = `rq_${this.newId().replace(/-/g, '')}`; const validUntil = addMin(now, QUOTE_MINUTES);
    const rec: QuoteRecord = { quoteId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId, examRef: exam.examRef, modality: exam.modality, payer, amountMinor, currency: exam.currency, priceBasis: exam.priceBasis, financial: eff.financial, validUntil, subjectKey: ctx.actor.subjectId ? subjectKeyOf(ctx.actor) : null };
    if (!(await this.d.store.create('QUOTE', ctx.siteId, quoteId, rec))) return fail('QUOTE_CONFLICT', 'quote id collision');
    return { quoteId, total: { amountMinor, currency: exam.currency }, mandatoryFees: [], durationMinutes: exam.durationMinutes, validUntil, estimate, cancellationTerms: 'FREE_BEFORE_EXAMINATION' };
  }

  // ───────────────────────── request ─────────────────────────
  async request(ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }) {
    const { scope, link } = await this.scopeOf(ctx); const now = this.now(); const subjectKey = subjectKeyOf(ctx.actor);
    const q = await this.d.store.read<QuoteRecord>('QUOTE', ctx.siteId, String(input.quoteId));
    if (!q || q.data.organizationId !== ctx.organizationId) return fail('QUOTE_NOT_FOUND', 'unknown quote');
    if (Date.parse(q.data.validUntil) <= now.getTime()) return fail('QUOTE_EXPIRED', 'the quote expired; request a new one');
    if (q.data.subjectKey && q.data.subjectKey !== subjectKey) return fail('QUOTE_NOT_FOUND', 'unknown quote');
    const exam = await this.examOf(scope, ctx, q.data.examRef);
    const p = (input.payload ?? {}) as { slotRef?: unknown; startsAt?: unknown; answers?: Partial<PatientAnswers>; insurance?: { insurerRef?: unknown; memberRef?: unknown } };
    if (typeof p.slotRef !== 'string' || typeof p.startsAt !== 'string' || Number.isNaN(Date.parse(p.startsAt))) return fail('SLOT_REQUIRED', 'choose a time first');
    const answers: PatientAnswers = { payer: q.data.payer, pregnancyPossible: (['YES', 'NO', 'UNKNOWN'] as const).includes(p.answers?.pregnancyPossible as never) ? p.answers!.pregnancyPossible! : 'UNKNOWN', implants: (['YES', 'NO', 'UNKNOWN'] as const).includes(p.answers?.implants as never) ? p.answers!.implants! : 'UNKNOWN', priorImaging: p.answers?.priorImaging === true };
    let insuranceRef: string | null = null;
    if (answers.payer === 'INSURANCE') {
      const insurer = typeof p.insurance?.insurerRef === 'string' ? p.insurance.insurerRef : '';
      if (!insurer) return fail('INSURANCE_REQUIRED', 'name the insurer');
      if (!exam.insurance.accepted.includes(insurer)) return fail('INSURER_NOT_ACCEPTED', 'this insurer is not accepted for the examination');
      insuranceRef = insurer;
    }
    // Re-derive the resources on the server and require the very same option the page showed: the client never names a machine, room or person.
    const to = addMin(new Date(Date.parse(p.startsAt)), exam.durationMinutes + 1); const { options } = await this.plan(scope, link, exam, q.data.branchId, p.startsAt, to);
    const opt = options.find((o) => o.startsAt === new Date(p.startsAt as string).toISOString() && o.slotRef === p.slotRef);
    if (!opt) return fail('SLOT_NOT_AVAILABLE', 'that time is no longer available');
    const roster = await this.centre(() => this.d.centre.roster(scope));
    const kinds = requiredChecks(exam, answers); const routing = routeChecks(kinds, q.data.branchId, ctx.organizationId, roster, () => this.newId());
    const requestId = `rr_${this.newId().replace(/-/g, '')}`; const eff = await this.effectiveScope(ctx);
    const reservation: Reservation = { reservationId: requestId, examRef: exam.examRef, branchId: opt.branchId, modality: opt.modality, equipmentId: opt.equipmentId, roomId: opt.roomId, staff: opt.staff, startsAt: opt.startsAt, endsAt: opt.endsAt, durationMinutes: exam.durationMinutes };
    const holdExpiresAt = addMin(now, HOLD_MINUTES);
    const held = await this.centre(() => this.d.centre.hold(scope, { requestId, reservation, expiresAt: holdExpiresAt }));
    if (!held.held) return fail(held.reason, 'that time was just taken; choose another');
    const paymentRequired = q.data.payer === 'SELF_PAY' && q.data.amountMinor > 0;
    let journey = newJourney({ journeyId: requestId, correlationId: ctx.correlationId, siteId: ctx.siteId, product: 'RADIOLOGY', paymentRequired, reservationExpiresAt: holdExpiresAt });
    let rad = newRadiologyState(q.data.payer === 'INSURANCE' ? 'PENDING' : 'NOT_APPLICABLE');
    rad = applyRadiologyEvent(rad, { eventId: 'init-appt', axis: 'appointment', to: 'HELD', seq: 1 }).state;
    const rec: RequestRecord = {
      requestId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: q.data.branchId, facilityId: scope.facilityId, correlationId: ctx.correlationId, subjectKey, actorKind: ctx.actor.kind,
      examRef: exam.examRef, modality: exam.modality, quoteId: q.data.quoteId, answers, insuranceRef, insurance: rad.insurance, amountMinor: q.data.amountMinor, currency: q.data.currency, financial: q.data.financial, mode: eff.mode, brandingSource: eff.branding.source,
      reservation, holdExpiresAt, checks: routing.checks, unroutable: routing.unroutable, journey, radiology: rad, accession: null, centreRef: null, paymentReference: null, incidents: [], compensations: [], version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString(),
    };
    if (!(await this.d.store.create('REQUEST', ctx.siteId, requestId, rec, 'OPEN'))) { await this.d.centre.release(scope, requestId).catch(() => undefined); return fail('REQUEST_CONFLICT', 'request id collision'); }
    try {
      const w = await this.centre(() => this.d.centre.submitWorkItem(scope, { requestId, correlationId: ctx.correlationId, examRef: exam.examRef, subjectKey, checks: routing.checks, payer: answers.payer, insuranceRef, financial: q.data.financial }));
      rec.centreRef = w.centreRef; rec.accession = w.accession;
    } catch (e) {
      await this.d.centre.release(scope, requestId).catch(() => undefined);
      await this.transition(rec, [{ kind: 'request', to: 'CANCELLED', id: 'centre-failed' }], 'OPEN->CLOSED');
      throw e;
    }
    rec.radiology = applyRadiologyEvent(rec.radiology, { eventId: 'init-review', axis: 'review', to: 'IN_REVIEW', seq: 1 }).state;
    const j = applyEvent(rec.journey, { eventId: 'init-request', axis: 'request', to: 'UNDER_REVIEW', seq: 1, at: now.toISOString(), correlationId: rec.correlationId }); rec.journey = j.state;
    await this.save(rec);
    await this.audit(ctx.siteId, 'REQUEST_SUBMITTED', { requestId, correlationId: ctx.correlationId, mode: eff.mode, unroutable: routing.unroutable });
    return { requestId, correlationId: ctx.correlationId, state: 'UNDER_REVIEW' as const, expectedResponse: routing.unroutable.length ? 'AFTER_STAFF_ROSTERED' : 'CENTRE_REVIEW', paymentRequired, reservationExpiresAt: holdExpiresAt };
  }

  // ───────────────────────── persistence helpers ─────────────────────────
  private async load(siteId: string, requestId: string): Promise<{ rec: RequestRecord; version: number } | null> {
    const r = await this.d.store.read<RequestRecord>('REQUEST', siteId, requestId); return r ? { rec: r.data, version: r.version } : null;
  }
  private async mine(ctx: CallContext, requestId: string): Promise<RequestRecord | null> {
    const r = await this.load(ctx.siteId, String(requestId));
    if (!r || r.rec.organizationId !== ctx.organizationId || (ctx.branchId && r.rec.branchId !== ctx.branchId)) return null;
    if (!ctx.actor.subjectId || r.rec.subjectKey !== subjectKeyOf(ctx.actor)) return null; // another patient's request looks exactly like a missing one
    return r.rec;
  }
  /** Compare-and-set save with one retry from the latest copy for non-conflicting edits. */
  private async save(rec: RequestRecord): Promise<void> {
    rec.updatedAt = this.now().toISOString();
    const cur = await this.d.store.read<RequestRecord>('REQUEST', rec.siteId, rec.requestId);
    if (!cur || cur.version !== rec.version) return fail('VERSION_CONFLICT', 'the request changed; reload');
    if (!(await this.d.store.update('REQUEST', rec.siteId, rec.requestId, { ...rec, version: rec.version + 1 }, cur.version, TERMINAL_REQUEST.has(rec.journey.request) ? 'CLOSED' : 'OPEN'))) return fail('VERSION_CONFLICT', 'the request changed; reload');
    rec.version += 1;
  }
  private async audit(siteId: string, action: string, detail: Record<string, unknown>): Promise<void> { await this.d.store.create('AUDIT', siteId, `${this.now().toISOString()}|${this.newId()}`, { action, at: this.now().toISOString(), ...detail }); }
  /** Applies engine journey events (request, payment, release) and records any compensation exactly once. */
  private async transition(rec: RequestRecord, evs: Array<{ kind: 'request' | 'payment' | 'release'; to: string; id: string; seq?: number }>, _status?: string): Promise<Compensation[]> {
    const all: Compensation[] = [];
    for (const e of evs) {
      const r = applyEvent(rec.journey, { eventId: `${rec.requestId}:${e.id}`, axis: e.kind, to: e.to, seq: nextSeq(rec.journey.seq[e.kind], e.seq), at: this.now().toISOString(), correlationId: rec.correlationId });
      rec.journey = r.state; all.push(...r.compensations);
    }
    for (const c of all) rec.compensations.push(`${c.kind}:${c.reason}`);
    return all;
  }
  private rad(rec: RequestRecord, axis: RadiologyAxis, to: string, id: string, seq?: number) {
    const r = applyRadiologyEvent(rec.radiology, { eventId: `${rec.requestId}:${id}`, axis, to, seq: nextSeq(rec.radiology.seq[axis], seq) }); rec.radiology = r.state; return r.outcome;
  }
  private async executeCompensations(scope: CentreScope, rec: RequestRecord, comps: readonly Compensation[]): Promise<void> {
    for (const c of comps) {
      if (c.kind === 'RELEASE_RESERVATION') await this.d.centre.release(scope, rec.requestId).catch(() => undefined);
      await this.audit(rec.siteId, `COMPENSATION_${c.kind}`, { requestId: rec.requestId, reason: c.reason });
    }
  }

  // ───────────────────────── status ─────────────────────────
  private view(rec: RequestRecord, docs: readonly DocumentRecord[]): RadiologyStatus {
    const clean = new Set(docs.filter((x) => x.scan === 'CLEAN').map((x) => x.kind));
    const need: DocumentKind[] = documentsRequiredFor(rec).filter((k) => !docs.some((x) => x.kind === k && x.scan !== 'REJECTED'));
    const exam = ({ NOT_STARTED: 'NOT_STARTED', IN_PROGRESS: 'IN_PROGRESS', ACQUIRED: 'COMPLETED', FAILED: 'FAILED' } as const)[rec.radiology.examination];
    const attention: RadiologyStatus['needsAttention'] = rec.radiology.appointment === 'RESCHEDULE_NEEDED' ? 'RESCHEDULE_NEEDED' : rec.unroutable.length ? 'NO_QUALIFIED_STAFF_ROSTERED' : rec.radiology.insurance === 'DENIED' ? 'INSURANCE_DENIED' : need.length ? 'DOCUMENTS_NEEDED' : rec.radiology.insurance === 'PENDING' ? 'INSURANCE_PENDING' : 'NONE';
    void clean;
    const mismatch = rec.incidents.some((i) => (i.kind === 'STUDY_MISMATCH' || i.kind === 'STUDY_MISSING') && !i.resolvedAt);
    return {
      requestId: rec.requestId, correlationId: rec.correlationId, request: rec.journey.request, payment: rec.journey.payment, fulfillment: exam, release: rec.journey.release, updatedAt: rec.updatedAt,
      radiology: { review: rec.radiology.review, appointment: rec.radiology.appointment, examination: rec.radiology.examination, interpretation: rec.radiology.interpretation, insurance: rec.radiology.insurance, reportVersion: rec.radiology.reportVersion },
      checks: rec.checks.map((c) => ({ kind: c.kind, status: c.status })), documentsOutstanding: need,
      appointment: rec.reservation && ['HELD', 'CONFIRMED'].includes(rec.radiology.appointment) ? { startsAt: rec.reservation.startsAt, endsAt: rec.reservation.endsAt, branchId: rec.reservation.branchId, modality: rec.reservation.modality } : null,
      holdExpiresAt: rec.radiology.appointment === 'HELD' ? rec.holdExpiresAt : null,
      images: { available: rec.journey.release === 'RELEASED' && !mismatch, reason: rec.journey.release !== 'RELEASED' ? 'NOT_RELEASED' : mismatch ? 'UNAVAILABLE' : 'AVAILABLE' },
      needsAttention: attention, scope: { mode: rec.mode, brandingSource: rec.brandingSource, financialEntity: rec.financial.entity },
    };
  }
  private async docsOf(rec: RequestRecord): Promise<DocumentRecord[]> { return (await this.d.store.list<DocumentRecord>('DOCUMENT', rec.siteId, { keyPrefix: `${rec.requestId}:` })).map((x) => x.data); }
  async status(ctx: CallContext, requestId: string): Promise<RadiologyStatus | null> {
    const rec = await this.mine(ctx, requestId); if (!rec) return null;
    const fresh = await this.expireHold(rec); return this.view(fresh, await this.docsOf(fresh));
  }
  /** A held reservation that lapsed before confirmation expires the request exactly once; the hold is released at the centre. */
  private async expireHold(rec: RequestRecord): Promise<RequestRecord> {
    const r = expireIfDue(rec.journey, this.now(), `${rec.requestId}:expire`, rec.journey.seq.request + 1);
    if (r.outcome !== 'APPLIED') return rec;
    rec.journey = r.state; this.rad(rec, 'appointment', 'CANCELLED', 'expire'); this.rad(rec, 'review', 'REJECTED', 'expire-review');
    for (const c of r.compensations) rec.compensations.push(`${c.kind}:${c.reason}`);
    await this.save(rec); await this.executeCompensations({ siteId: rec.siteId, organizationId: rec.organizationId, branchId: rec.branchId, facilityId: rec.facilityId }, rec, r.compensations);
    return rec;
  }

  // ───────────────────────── patient actions ─────────────────────────
  async cancel(ctx: CallContext, input: { requestId: string; reason?: string }) {
    const rec = await this.mine(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    if (TERMINAL_REQUEST.has(rec.journey.request)) return this.view(rec, await this.docsOf(rec));
    if (rec.radiology.examination !== 'NOT_STARTED') return fail('CANCEL_NOT_ALLOWED', 'the examination has started');
    const comps = await this.transition(rec, [{ kind: 'request', to: 'CANCELLED', id: 'cancel' }]);
    this.rad(rec, 'appointment', 'CANCELLED', 'cancel'); await this.save(rec);
    await this.executeCompensations({ siteId: rec.siteId, organizationId: rec.organizationId, branchId: rec.branchId, facilityId: rec.facilityId }, rec, comps);
    await this.audit(rec.siteId, 'REQUEST_CANCELLED_BY_PATIENT', { requestId: rec.requestId });
    return this.view(rec, await this.docsOf(rec));
  }
  /** The patient asks to confirm. This never forces anything: it re-evaluates the gate; a request that is not ready stays UNDER_REVIEW and says why. */
  async confirm(ctx: CallContext, input: { requestId: string }) {
    const rec = await this.mine(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    const fresh = await this.expireHold(rec);
    if (TERMINAL_REQUEST.has(fresh.journey.request)) return fail('REQUEST_CLOSED', `request is ${fresh.journey.request}`);
    const done = await this.tryConfirm(fresh);
    return { requestId: done.requestId, correlationId: done.correlationId, state: (done.journey.request === 'CONFIRMED' ? 'CONFIRMED' : 'UNDER_REVIEW') as 'CONFIRMED' | 'UNDER_REVIEW', expectedResponse: done.journey.request === 'CONFIRMED' ? null : 'CENTRE_REVIEW', paymentRequired: done.journey.payment === 'PENDING', reservationExpiresAt: done.radiology.appointment === 'HELD' ? done.holdExpiresAt : null };
  }
  /** The single place a request becomes CONFIRMED: through confirmGate. */
  private async tryConfirm(rec: RequestRecord): Promise<RequestRecord> {
    if (rec.journey.request === 'CONFIRMED') return rec;
    const scope: CentreScope = { siteId: rec.siteId, organizationId: rec.organizationId, branchId: rec.branchId, facilityId: rec.facilityId };
    const live = !!rec.reservation && rec.radiology.appointment === 'HELD' && !!rec.holdExpiresAt && Date.parse(rec.holdExpiresAt) > this.now().getTime();
    const gate = confirmGate({ checks: rec.checks, unroutable: rec.unroutable, review: rec.radiology.review, insurance: rec.radiology.insurance, reservationLive: live });
    if (!gate.ok) return rec;
    const c = await this.centre(() => this.d.centre.confirmHold(scope, rec.requestId));
    if (!c.confirmed) { this.rad(rec, 'appointment', 'RESCHEDULE_NEEDED', 'confirm-lost'); await this.incident(rec, 'RESERVATION_LOST', {}); await this.save(rec); return rec; }
    await this.transition(rec, [{ kind: 'request', to: 'CONFIRMED', id: 'confirm' }]); this.rad(rec, 'appointment', 'CONFIRMED', 'confirm');
    rec.holdExpiresAt = null; rec.journey = { ...rec.journey, reservation: { held: false, expiresAt: null } };
    await this.save(rec); await this.audit(rec.siteId, 'REQUEST_CONFIRMED', { requestId: rec.requestId });
    return rec;
  }
  private async incident(rec: RequestRecord, kind: IncidentRecord['kind'], detail: Record<string, unknown>): Promise<void> {
    rec.incidents.push({ incidentId: this.newId(), requestId: rec.requestId, kind, detail, at: this.now().toISOString(), resolvedAt: null });
  }
  async paymentReference(ctx: CallContext, input: { requestId: string }) {
    const rec = await this.mine(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    if (rec.paymentReference) return JSON.parse(rec.paymentReference) as { reference: string; expiresAt: string; provider: string };
    if (rec.journey.request !== 'CONFIRMED') return fail('NOT_CONFIRMED', 'payment opens after the centre confirms the appointment');
    if (!(rec.journey.payment === 'PENDING' || rec.journey.payment === 'FAILED') || rec.amountMinor <= 0) return fail('PAYMENT_NOT_REQUIRED', 'nothing to pay online for this request');
    const ref = await this.d.payments.reference({ requestId: rec.requestId, amountMinor: rec.amountMinor, currency: rec.currency, financial: rec.financial });
    rec.paymentReference = JSON.stringify(ref); await this.save(rec); return ref;
  }

  // ───────────────────────── documents ─────────────────────────
  async submitDocument(ctx: CallContext, input: { requestId: string; document: { kind: unknown; mime: unknown; contentBase64: unknown } }) {
    const rec = await this.mine(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    if (TERMINAL_REQUEST.has(rec.journey.request)) return fail('REQUEST_CLOSED', 'the request is closed');
    const b64 = input.document?.contentBase64;
    if (typeof b64 !== 'string' || b64.length > Math.ceil((5 * 1024 * 1024 * 4) / 3) + 8 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return fail('DOCUMENT_CONTENT_MISMATCH', 'document must be base64 and at most 5 MB');
    const bytes = Buffer.from(b64, 'base64'); const chk = checkDocument(input.document.kind, input.document.mime, bytes);
    if (!chk.ok) return fail(chk.code, 'document refused');
    const kind = input.document.kind as DocumentKind;
    const wanted = documentsRequiredFor(rec); const optional: DocumentKind[] = ['PRIOR_REPORT', 'LAB_RESULT', 'INSURANCE_APPROVAL'];
    if (!wanted.includes(kind) && !optional.includes(kind)) return fail('DOCUMENT_NOT_NEEDED', 'this request does not need that document');
    const existing = (await this.docsOf(rec)).find((x) => x.sha256 === chk.sha256 && x.kind === kind);
    if (existing) return this.view(rec, await this.docsOf(rec));
    const documentId = `rd_${this.newId().replace(/-/g, '')}`; const { storageRef } = await this.d.vault.put({ siteId: rec.siteId, requestId: rec.requestId, documentId, bytes });
    const scan = await this.d.scanner.scan(chk.sha256, bytes);
    const doc: DocumentRecord = { documentId, requestId: rec.requestId, siteId: rec.siteId, kind, mime: String(input.document.mime), sizeBytes: chk.sizeBytes, sha256: chk.sha256, storageRef, scan, submittedBy: rec.subjectKey, createdAt: this.now().toISOString() };
    await this.d.store.create('DOCUMENT', rec.siteId, `${rec.requestId}:${documentId}`, doc, scan);
    await this.audit(rec.siteId, 'DOCUMENT_SUBMITTED', { requestId: rec.requestId, documentId, kind, scan });
    return this.view(rec, await this.docsOf(rec));
  }
  /** Staff open a document only when it is CLEAN, the request is theirs (organisation and branch) and they are active; the vault reference is returned, never the bytes. */
  async documentForStaff(staff: StaffPrincipal, siteId: string, requestId: string, documentId: string): Promise<{ storageRef: string; mime: string } | null> {
    const r = await this.staffRequest(staff, siteId, requestId); if (!r) return null;
    const doc = (await this.d.store.read<DocumentRecord>('DOCUMENT', siteId, `${requestId}:${documentId}`))?.data;
    return doc && doc.scan === 'CLEAN' ? { storageRef: doc.storageRef, mime: doc.mime } : null;
  }

  // ───────────────────────── staff ─────────────────────────
  private async staffRequest(staff: StaffPrincipal, siteId: string, requestId: string): Promise<RequestRecord | null> {
    const link = await this.d.store.centreLink(siteId);
    if (!link || link.organizationId !== staff.organizationId) return null;
    const r = await this.load(siteId, requestId);
    if (!r || r.rec.organizationId !== staff.organizationId || !staff.branchIds.includes(r.rec.branchId)) return null;
    return r.rec;
  }
  // V6-B03 site worklist. The caller has already authorised the staff member for this organisation and branch.
  /** The branch of the centre or department behind a site; requests carry it even when the site itself is organisation wide. */
  async centreBranch(siteId: string): Promise<string | null> { return (await this.d.store.centreLink(siteId))?.branchId ?? null; }
  async staffList(siteId: string, organizationId: string, limit: number): Promise<StaffRequestRow[]> {
    await this.expireDue(siteId);
    const rows = await this.d.store.list<RequestRecord>('REQUEST', siteId, { limit });
    return rows.map((r) => r.data).filter((r) => r.organizationId === organizationId).map((r) => this.staffRow(r));
  }
  async staffGet(siteId: string, organizationId: string, requestId: string): Promise<StaffRequestRow | null> {
    const r = await this.load(siteId, requestId);
    return r && r.rec.organizationId === organizationId ? this.staffRow(await this.expireHold(r.rec)) : null;
  }
  private staffRow(r: RequestRecord): StaffRequestRow {
    const j = r.journey; const waiting = j.request === 'RECEIVED' || j.request === 'UNDER_REVIEW';
    const actions: StaffAction[] = waiting ? ['DECLINE'] : [];
    return { requestId: r.requestId, correlationId: r.correlationId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product: 'RADIOLOGY', kind: 'EXAMINATION', request: j.request, payment: j.payment, fulfillment: j.fulfillment, startsAt: r.reservation?.startsAt ?? null, holdExpiresAt: waiting ? r.holdExpiresAt : null, createdAt: r.createdAt, updatedAt: r.updatedAt, actions, note: waiting ? 'CHECKS_IN_RADIOLOGY' : null };
  }
  async worklist(staff: StaffPrincipal, siteId: string, role: StaffMember['roles'][number]): Promise<Array<{ requestId: string; branchId: string; checks: CheckKind[]; status: RadiologyStatus['radiology']; correlationId: string }>> {
    const link = await this.d.store.centreLink(siteId); if (!link || link.organizationId !== staff.organizationId) return [];
    const rows = await this.d.store.list<RequestRecord>('REQUEST', siteId, { status: 'OPEN' });
    return rows.map((r) => r.data).filter((r) => r.organizationId === staff.organizationId && staff.branchIds.includes(r.branchId)).map((r) => ({ r, mine: r.checks.filter((c) => c.status === 'PENDING' && c.assigneePool.includes(staff.sub) && c.routedTo === role) }))
      .filter((x) => x.mine.length > 0).map((x) => ({ requestId: x.r.requestId, branchId: x.r.branchId, checks: x.mine.map((c) => c.kind), status: this.view(x.r, []).radiology, correlationId: x.r.correlationId }));
  }
  async decideCheck(staff: StaffPrincipal, siteId: string, requestId: string, checkId: string, outcome: 'PASSED' | 'FAILED', note?: string): Promise<RadiologyStatus> {
    const rec = await this.staffRequest(staff, siteId, requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    if (TERMINAL_REQUEST.has(rec.journey.request)) return fail('REQUEST_CLOSED', 'the request is closed');
    const scope: CentreScope = { siteId, organizationId: rec.organizationId, branchId: rec.branchId, facilityId: rec.facilityId };
    const roster = await this.centre(() => this.d.centre.roster(scope));
    const docs = await this.docsOf(rec); const cleanKinds = new Set(docs.filter((x) => x.scan === 'CLEAN').map((x) => x.kind));
    const check = rec.checks.find((c) => c.checkId === checkId);
    const dec = mayDecideCheck(check, roster.find((s) => s.staffId === staff.sub), { organizationId: rec.organizationId, branchId: rec.branchId }, cleanKinds, outcome);
    if (!dec.ok) return fail(dec.code, 'check not decided');
    check!.status = outcome; check!.decidedBy = staff.sub; check!.decidedAt = this.now().toISOString(); check!.note = note?.slice(0, 300) ?? null;
    if (check!.kind === 'INSURANCE_PREAUTH') { rec.radiology = { ...rec.radiology, insurance: outcome === 'PASSED' ? 'APPROVED' : 'DENIED' }; rec.insurance = rec.radiology.insurance; }
    if (outcome === 'FAILED' && check!.kind !== 'INSURANCE_PREAUTH') {
      const comps = await this.transition(rec, [{ kind: 'request', to: 'DECLINED', id: `decline-${checkId}` }]); this.rad(rec, 'review', 'REJECTED', `rej-${checkId}`); this.rad(rec, 'appointment', 'CANCELLED', `rej-appt-${checkId}`);
      await this.save(rec); await this.executeCompensations(scope, rec, comps); await this.audit(siteId, 'REQUEST_DECLINED_BY_CHECK', { requestId, kind: check!.kind, by: staff.sub }); return this.view(rec, docs);
    }
    if (rec.checks.every((c) => c.status === 'PASSED' || c.status === 'WAIVED_BY_POLICY')) this.rad(rec, 'review', 'APPROVED', `appr-${checkId}`);
    await this.save(rec); await this.audit(siteId, 'CHECK_DECIDED', { requestId, kind: check!.kind, outcome, by: staff.sub });
    const done = await this.tryConfirm(rec); return this.view(done, await this.docsOf(done));
  }
  /** Staff decline a request (for example insurance denied and the patient does not switch to self-pay). */
  async decline(staff: StaffPrincipal, siteId: string, requestId: string, reason: string): Promise<RadiologyStatus> {
    const rec = await this.staffRequest(staff, siteId, requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    if (TERMINAL_REQUEST.has(rec.journey.request)) return this.view(rec, await this.docsOf(rec));
    const comps = await this.transition(rec, [{ kind: 'request', to: 'DECLINED', id: 'decline' }]); this.rad(rec, 'review', 'REJECTED', 'decline'); this.rad(rec, 'appointment', 'CANCELLED', 'decline-appt');
    await this.save(rec); await this.executeCompensations({ siteId, organizationId: rec.organizationId, branchId: rec.branchId, facilityId: rec.facilityId }, rec, comps);
    await this.audit(siteId, 'REQUEST_DECLINED', { requestId, by: staff.sub, reason: reason.slice(0, 200) }); return this.view(rec, await this.docsOf(rec));
  }
  /** Machine downtime: every open request on that machine is moved to another qualified machine/room/staff set or marked RESCHEDULE_NEEDED. Nothing is dropped or double-booked. */
  async handleDowntime(staff: StaffPrincipal, siteId: string, equipmentId: string): Promise<Array<{ requestId: string; result: 'REASSIGNED' | 'NONE_AVAILABLE' | 'UNCHANGED' }>> {
    const link = await this.d.store.centreLink(siteId); if (!link || link.organizationId !== staff.organizationId) return [];
    const out: Array<{ requestId: string; result: 'REASSIGNED' | 'NONE_AVAILABLE' | 'UNCHANGED' }> = [];
    const open = (await this.d.store.list<RequestRecord>('REQUEST', siteId, { status: 'OPEN' })).map((x) => x.data).filter((r) => r.organizationId === staff.organizationId && staff.branchIds.includes(r.branchId) && r.reservation?.equipmentId === equipmentId && ['HELD', 'CONFIRMED'].includes(r.radiology.appointment));
    for (const rec of open) out.push({ requestId: rec.requestId, result: await this.moveReservation(rec, 'MACHINE_DOWNTIME', { equipmentId }) });
    return out;
  }
  async reassignStaff(staff: StaffPrincipal, siteId: string, requestId: string, unavailableStaffId: string): Promise<'REASSIGNED' | 'NONE_AVAILABLE' | 'UNCHANGED'> {
    const rec = await this.staffRequest(staff, siteId, requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    return this.moveReservation(rec, 'STAFF_UNAVAILABLE', { staffId: unavailableStaffId });
  }
  private async moveReservation(rec: RequestRecord, reason: 'MACHINE_DOWNTIME' | 'STAFF_UNAVAILABLE', failed: { equipmentId?: string; staffId?: string }): Promise<'REASSIGNED' | 'NONE_AVAILABLE' | 'UNCHANGED'> {
    const res = rec.reservation; if (!res || TERMINAL_REQUEST.has(rec.journey.request) || rec.radiology.examination !== 'NOT_STARTED') return 'UNCHANGED';
    if (failed.staffId && !res.staff.some((s) => s.staffId === failed.staffId)) return 'UNCHANGED';
    const link = await this.d.store.centreLink(rec.siteId); if (!link) return 'UNCHANGED';
    const scope: CentreScope = { siteId: rec.siteId, organizationId: rec.organizationId, branchId: rec.branchId, facilityId: rec.facilityId };
    const exam = (await this.centre(() => this.d.centre.exams(scope))).find((e) => e.examRef === rec.examRef); if (!exam) return 'UNCHANGED';
    const horizon = addMin(new Date(res.startsAt), 14 * 24 * 60);
    const { base } = await this.plan(scope, link, exam, rec.branchId, res.startsAt, horizon, { ignoreRequestId: rec.requestId });
    const out = reassign(res, reason, { exam, branchId: rec.branchId, equipment: base.equipment, rooms: base.rooms, downtime: base.downtime, bookings: base.bookings, roster: base.roster, staffBusy: [], organizationId: link.organizationId, now: base.now, openingHours: base.openingHours }, failed);
    if (out.result === 'REASSIGNED' && out.to) {
      const to: Reservation = { ...res, equipmentId: out.to.equipmentId, roomId: out.to.roomId, staff: out.to.staff, startsAt: out.to.startsAt, endsAt: out.to.endsAt };
      const mv = await this.centre(() => this.d.centre.move(scope, rec.requestId, to));
      if (mv.moved) { rec.reservation = to; await this.incident(rec, 'MACHINE_DOWNTIME', { reason, newStart: to.startsAt }); await this.save(rec); await this.audit(rec.siteId, 'RESERVATION_REASSIGNED', { requestId: rec.requestId, reason }); return 'REASSIGNED'; }
    }
    if (rec.radiology.appointment !== 'RESCHEDULE_NEEDED') this.rad(rec, 'appointment', 'RESCHEDULE_NEEDED', `resched-${reason}`);
    await this.d.centre.release(scope, rec.requestId).catch(() => undefined); rec.reservation = { ...res }; await this.incident(rec, 'MACHINE_DOWNTIME', { reason, noAlternative: true }); await this.save(rec); return 'NONE_AVAILABLE';
  }

  // ───────────────────────── events from the centre (RIS/PACS) and the payment path ─────────────────────────
  async applyCentreEvent(siteId: string, requestId: string, ev: { eventId: string; kind: 'EXAM_STARTED' | 'EXAM_ACQUIRED' | 'EXAM_FAILED' | 'ATTENDED' | 'MISSED' | 'INTERPRETATION_PENDING' | 'INTERPRETATION_STARTED' | 'REPORT_FINAL' | 'REPORT_RELEASED' | 'REPORT_REVISED' | 'REPORT_WITHDRAWN' | 'PAYMENT_AUTHORIZED' | 'PAYMENT_PAID' | 'PAYMENT_FAILED' | 'PAYMENT_REFUND_PENDING' | 'PAYMENT_REFUNDED'; seq: number; accession?: string }): Promise<{ outcome: string; status: RadiologyStatus }> {
    const loaded = await this.load(siteId, requestId); if (!loaded) return fail('REQUEST_NOT_FOUND', 'no such request');
    const rec = loaded.rec; const id = ev.eventId; let outcome = 'APPLIED'; let comps: Compensation[] = [];
    if (rec.journey.seen.includes(`${rec.requestId}:${id}`) || rec.radiology.seen.includes(`${rec.requestId}:${id}`)) outcome = 'DUPLICATE';
    else {
      const s = ev.seq;
      const j = (axis: 'request' | 'payment' | 'release', to: string): void => { const before = rec.journey; comps = comps.concat(applyEventInline(rec, axis, to, id, s, this.now())); if (rec.journey === before) outcome = 'IGNORED'; };
      const r = (axis: RadiologyAxis, to: string): void => { const o = this.rad(rec, axis, to, id, s); if (o !== 'APPLIED') outcome = o; };
      if (ev.accession && !rec.accession) rec.accession = ev.accession;
      switch (ev.kind) {
        case 'EXAM_STARTED': r('examination', 'IN_PROGRESS'); this.rad(rec, 'appointment', 'ATTENDED', `${id}:att`); break;
        case 'EXAM_ACQUIRED': r('examination', 'ACQUIRED'); this.rad(rec, 'interpretation', 'PENDING_INTERPRETATION', `${id}:pi`); break;
        case 'EXAM_FAILED': r('examination', 'FAILED'); break;
        case 'ATTENDED': r('appointment', 'ATTENDED'); break;
        case 'MISSED': r('appointment', 'MISSED'); break;
        case 'INTERPRETATION_PENDING': r('interpretation', 'PENDING_INTERPRETATION'); break;
        case 'INTERPRETATION_STARTED': r('interpretation', 'IN_INTERPRETATION'); break;
        case 'REPORT_FINAL': r('interpretation', 'FINAL'); break;
        case 'REPORT_RELEASED': j('release', 'RELEASED'); break;
        case 'REPORT_REVISED': r('interpretation', 'REVISED'); if (rec.journey.release === 'RELEASED') applyEventInline(rec, 'release', 'WITHDRAWN', `${id}:wd`, rec.journey.seq.release + 1, this.now()); await this.incident(rec, 'REPORT_REVISED', { version: rec.radiology.reportVersion }); break;
        case 'REPORT_WITHDRAWN': j('release', 'WITHDRAWN'); break;
        case 'PAYMENT_AUTHORIZED': j('payment', 'AUTHORIZED'); break;
        case 'PAYMENT_PAID': j('payment', 'PAID'); break;
        case 'PAYMENT_FAILED': j('payment', 'FAILED'); break;
        case 'PAYMENT_REFUND_PENDING': j('payment', 'REFUND_PENDING'); break;
        case 'PAYMENT_REFUNDED': j('payment', 'REFUNDED'); break;
      }
      for (const c of comps) rec.compensations.push(`${c.kind}:${c.reason}`);
      if (outcome === 'APPLIED' || outcome === 'IGNORED') await this.save(rec);
      await this.executeCompensations({ siteId, organizationId: rec.organizationId, branchId: rec.branchId, facilityId: rec.facilityId }, rec, comps);
    }
    return { outcome, status: this.view(rec, await this.docsOf(rec)) };
  }

  // ───────────────────────── viewer handoff, report and sharing ─────────────────────────
  private async releasedRequest(ctx: CallContext, requestId: string): Promise<RequestRecord> {
    const rec = await this.mine(ctx, requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    if (rec.journey.release !== 'RELEASED') return fail('REPORT_NOT_RELEASED', 'the report is not released');
    return rec;
  }
  async portalHandoff(ctx: CallContext, input: { requestId?: string; device?: DeviceClass }) {
    if (ctx.actor.kind !== 'PASSPORT' || !ctx.actor.subjectId) return fail('SIGN_IN_REQUIRED', 'sign in with your Kiorly Passport');
    if (!(await this.d.flags.isOn(RADIOLOGY_PORTAL_FLAG, ctx.organizationId))) return fail('PORTAL_GATE_OFF', 'the patient portal is not enabled for this centre');
    const { scope } = await this.scopeOf(ctx); const audience = { siteId: ctx.siteId, branchId: ctx.branchId };
    const portal = async (path: string) => { const h = await this.d.handoff.issuePortal({ siteId: ctx.siteId, returnPath: path, callerSub: ctx.actor.subjectId! }); if (!h.ok) return fail('HANDOFF_REFUSED', h.code); return { url: h.url, expiresAt: h.expiresAt, audience }; };
    if (!input.requestId) return { ...(await portal('/patient')), kind: 'PORTAL' as const, fallback: { kind: 'NONE' as const } };
    const rec = await this.releasedRequest(ctx, input.requestId); const device = input.device ?? 'VIEWER_CAPABLE';
    const reportPath = `/patient/radiology/${rec.requestId}/report`;
    const unavailable = async (why: 'STUDY_UNAVAILABLE' | 'VIEWER_NOT_OFFERED') => ({ ...(await portal(reportPath)), kind: 'REPORT_PAGE' as const, fallback: chooseFallback(device, why !== 'VIEWER_NOT_OFFERED', why !== 'STUDY_UNAVAILABLE') });
    if (!rec.accession) return unavailable('STUDY_UNAVAILABLE');
    let study: StudyFacts | null = null;
    try { study = await this.d.centre.study(scope, rec.accession); } catch (e) { if (!(e instanceof CentreUnavailableError)) throw e; return unavailable('STUDY_UNAVAILABLE'); }
    const match = verifyStudyMatch({ accession: rec.accession, subjectKey: rec.subjectKey, organizationId: rec.organizationId, modality: rec.modality, appointmentStartsAt: rec.reservation?.startsAt ?? null }, study);
    if (!match.ok) {
      // Never tell the patient it is a mismatch and never open the study; staff get an incident to resolve.
      const fresh = (await this.load(rec.siteId, rec.requestId))!.rec; await this.incident(fresh, match.code === 'STUDY_MISSING' ? 'STUDY_MISSING' : 'STUDY_MISMATCH', { code: match.code }); await this.save(fresh);
      await this.audit(rec.siteId, 'STUDY_NOT_OPENED', { requestId: rec.requestId, code: match.code }); return unavailable('STUDY_UNAVAILABLE');
    }
    if (device !== 'VIEWER_CAPABLE') return { ...(await portal(reportPath)), kind: 'REPORT_PAGE' as const, fallback: chooseFallback(device, true, true) };
    let v: { url: string; expiresAt: string } | null = null;
    try { v = await this.d.centre.viewer(scope, { accession: rec.accession, subjectKey: rec.subjectKey, device }); } catch (e) { if (!(e instanceof CentreUnavailableError)) throw e; return unavailable('VIEWER_NOT_OFFERED'); }
    if (!v) return unavailable('VIEWER_NOT_OFFERED');
    const ok = checkViewerUrl(v.url, this.d.viewerOrigins, v.expiresAt, this.now());
    if (!ok.ok) { await this.audit(rec.siteId, 'VIEWER_URL_REFUSED', { requestId: rec.requestId, code: ok.code }); return unavailable('VIEWER_NOT_OFFERED'); }
    await this.audit(rec.siteId, 'VIEWER_HANDOFF_ISSUED', { requestId: rec.requestId });
    return { url: v.url, expiresAt: v.expiresAt, audience, kind: 'VIEWER' as const, fallback: { kind: 'NONE' as const } };
  }
  /** The patient shares the released REPORT (never images) with a referrer or third party for 1 to 168 hours. The token is shown once; only its hash is stored. */
  async shareReport(ctx: CallContext, input: { requestId: string; audience: 'REFERRER' | 'THIRD_PARTY'; expiresInHours: number }) {
    if (ctx.actor.kind !== 'PASSPORT') return fail('SIGN_IN_REQUIRED', 'only the signed-in patient can share a report');
    if (!(await this.d.flags.isOn(RADIOLOGY_PORTAL_FLAG, ctx.organizationId))) return fail('PORTAL_GATE_OFF', 'the patient portal is not enabled for this centre');
    const hours = clampShareHours(input.expiresInHours); if (hours === null) return fail('SHARE_DURATION_INVALID', 'sharing lasts 1 to 168 hours');
    if (input.audience !== 'REFERRER' && input.audience !== 'THIRD_PARTY') return fail('SHARE_AUDIENCE_INVALID', 'audience must be REFERRER or THIRD_PARTY');
    const rec = await this.releasedRequest(ctx, input.requestId);
    const token = randomBytes(24).toString('base64url'); const shareId = `rs_${this.newId().replace(/-/g, '')}`; const now = this.now();
    const grant: ShareGrant & { versionAtShare: number } = { shareId, requestId: rec.requestId, siteId: rec.siteId, organizationId: rec.organizationId, audience: input.audience, createdBySubject: rec.subjectKey, tokenHash: shareTokenHash(token), expiresAt: addMin(now, hours * 60), revokedAt: null, uses: 0, createdAt: now.toISOString(), versionAtShare: rec.radiology.reportVersion };
    await this.d.store.create('SHARE', rec.siteId, shareId, grant); await this.d.store.create('SHARE_TOKEN', rec.siteId, grant.tokenHash, { shareId });
    await this.audit(rec.siteId, 'REPORT_SHARED', { requestId: rec.requestId, shareId, audience: input.audience, hours });
    return { shareId, token, expiresAt: grant.expiresAt };
  }
  async revokeShare(ctx: CallContext, input: { requestId: string; shareId: string }) {
    const rec = await this.mine(ctx, input.requestId); if (!rec) return fail('REQUEST_NOT_FOUND', 'no such request');
    const g = await this.d.store.read<ShareGrant & { versionAtShare: number }>('SHARE', rec.siteId, input.shareId);
    if (!g || g.data.requestId !== rec.requestId) return fail('SHARE_NOT_FOUND', 'no such share');
    if (!g.data.revokedAt) await this.d.store.update('SHARE', rec.siteId, input.shareId, { ...g.data, revokedAt: this.now().toISOString() }, g.version);
    await this.audit(rec.siteId, 'SHARE_REVOKED', { requestId: rec.requestId, shareId: input.shareId }); return { revoked: true };
  }
  /** Public read with a share token (renderer route). Every miss is the same SHARE_NOT_FOUND; the latest RELEASED report is served, never images, never another request. */
  async readSharedReport(siteId: string, organizationId: string, token: string) {
    const th = shareTokenHash(String(token)); const t = await this.d.store.read<{ shareId: string }>('SHARE_TOKEN', siteId, th);
    const g = t ? await this.d.store.read<ShareGrant & { versionAtShare: number }>('SHARE', siteId, t.data.shareId) : null;
    const loaded = g ? await this.load(siteId, g.data.requestId) : null;
    const rec = loaded?.rec;
    const dec = decideShareAccess(g?.data ?? null, String(token), { siteId, organizationId, now: this.now(), release: rec?.journey.release ?? 'NOT_RELEASED', reportVersion: rec?.radiology.reportVersion ?? 0, versionAtShare: g?.data.versionAtShare ?? 0 });
    if (!dec.ok) return dec;
    const scope: CentreScope = { siteId, organizationId, branchId: rec!.branchId, facilityId: rec!.facilityId };
    const report = rec!.accession ? await this.centre(() => this.d.centre.report(scope, rec!.accession!, rec!.subjectKey)) : null;
    if (!report || report.state !== 'RELEASED') return { ok: false as const, code: 'REPORT_WITHDRAWN' as const };
    await this.d.store.update('SHARE', siteId, g!.data.shareId, { ...g!.data, uses: g!.data.uses + 1 }, g!.version);
    return { ok: true as const, revisedSinceShared: dec.revisedSinceShared, report: { version: report.version, ...report.document } };
  }
  /** Staff-side expiry sweep for held reservations that lapsed. */
  async expireDue(siteId: string): Promise<number> {
    let n = 0; for (const r of await this.d.store.list<RequestRecord>('REQUEST', siteId, { status: 'OPEN' })) { const before = r.data.journey.request; const after = await this.expireHold(r.data); if (before !== after.journey.request) n++; }
    return n;
  }
  async incidents(staff: StaffPrincipal, siteId: string, requestId: string): Promise<IncidentRecord[]> { return (await this.staffRequest(staff, siteId, requestId))?.incidents ?? []; }
  async machineStatus(scope: CentreScope, equipmentId: string): Promise<'USABLE' | 'DOWN'> { const r = await this.centre(() => this.d.centre.equipment(scope)); const m = r.equipment.find((e) => e.equipmentId === equipmentId); return m && machineUsable(m, r.downtime, this.now()) ? 'USABLE' : 'DOWN'; }
}

function documentsRequiredFor(rec: RequestRecord): DocumentKind[] {
  // The request stores what the patient declared; the exam rules that created the checks decide the documents: a referral check implies a referral, insurance checks imply card (+ approval when pre-approval was required).
  const d: DocumentKind[] = [];
  if (rec.checks.some((c) => c.kind === 'REFERRAL_VERIFICATION')) d.push('REFERRAL');
  if (rec.answers.payer === 'INSURANCE') { d.push('INSURANCE_CARD'); }
  return d;
}
function applyEventInline(rec: RequestRecord, axis: 'request' | 'payment' | 'release', to: string, id: string, seq: number, now: Date): Compensation[] {
  const r = applyEvent(rec.journey, { eventId: `${rec.requestId}:${id}`, axis, to, seq, at: now.toISOString(), correlationId: rec.correlationId });
  rec.journey = r.state as JourneyState; return r.compensations;
}
export { documentsRequired, type SlotOption, type ExamType };
