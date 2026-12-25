import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { MARKETPLACE_OWNED_ACCESS, type MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { ApiError, badRequest, conflict, forbidden, notFound, unavailable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { kiorlyPatientRef } from '@kiorly/platform/passport/passport-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  acceptability, adherence, checkSlotRequest, checkTick, FAMILY_MAX_DAYS, familyMay, holdRefOf, outcomeTrend, parseProviderId, providerIdOf, sessionsLeft, slotsByDay, today, validateAnswers,
  type ProviderTarget, type VerticalProduct,
} from './vertical-core';
import { VerticalBookingStore } from './vertical-booking-store';
import { ProviderFacts, VERTICAL_PORT, VerticalPort, VerticalPortError } from './verticals.port';

const MARKET = 'EG';
const CLINIC_HOST = 'kiorly-clinic';
const ttl = 60_000;
type Who = { sub: string; dependantId?: string | null };

/**
 * Patient side of the Kiorly vertical products (wc-patient, wave 2): S01 online self-booking with held slots, S03 forms and T02 outcome questionnaires, S16 plan acceptance,
 * T03 home exercise adherence and N04 the family view. The provider owns every record and enforces its own flags (`<vertical>.online_booking`, `.digital_forms`,
 * `clinic.physio_hep_app`, `nurse.family_portal`); Kiorly keeps receipts only (holds and bookings, answer digests and scores, accepted plan versions, family grants) and
 * adds its own launch gates (Radiology bookings, the Dental category, home visits). The patient reaches a provider only as the per-organisation pseudonym `kxpr_...`.
 */
@Injectable()
export class VerticalsService {
  private readonly log = new Logger('verticals');
  private readonly listed = new Map<VerticalProduct, { at: number; items: ProviderFacts[] }>();
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, @Inject(VERTICAL_PORT) private readonly port: VerticalPort, @Inject(MARKETPLACE_OWNED_ACCESS) private readonly marketAccess: MarketplaceOwnedAccess, private readonly store: VerticalBookingStore) { store.useMarketplace(() => this.marketAccess.verticalBooking()); }

  // ── plumbing ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Provider answers reach the app with their status and code (FEATURE_DISABLED with its key, SLOT_UNAVAILABLE, PLAN_CHANGED...); an outage is 503 VERTICAL_UNAVAILABLE. */
  private err(e: unknown): never {
    if (e instanceof VerticalPortError) {
      if (e.transient) throw unavailable('VERTICAL_UNAVAILABLE', 'The provider could not be reached; try again', { retryable: true });
      throw new ApiError(e.status && e.status >= 400 && e.status < 500 ? e.status : 400, e.code, e.message, e.details);
    }
    throw e;
  }
  private async providers(product: VerticalProduct): Promise<ProviderFacts[]> {
    const c = this.listed.get(product);
    if (c && Date.now() - c.at < ttl) return c.items;
    const items = await this.port.providers(product).catch((e) => this.err(e));
    this.listed.set(product, { at: Date.now(), items });
    return items;
  }
  clearCache() { this.listed.clear(); }
  /** A provider id names a listed organisation of a known product; anything else is 404 (never a probe of unlisted organisations). */
  private async target(providerId: string): Promise<{ t: ProviderTarget; p: ProviderFacts }> {
    const t = parseProviderId(providerId);
    if (!t) throw notFound('PROVIDER_NOT_FOUND', 'Unknown provider');
    const p = (await this.providers(t.product)).find((x) => x.orgRef === t.orgRef && x.registrationId === t.registrationId);
    if (!p) throw notFound('PROVIDER_NOT_FOUND', 'Unknown provider');
    return { t, p };
  }
  /** Kiorly's own launch gates in front of booking: imaging bookings, the Dental category, home visits (GHV), else the marketplace. */
  private async gate(product: VerticalProduct, atHome: boolean) {
    const key = product === 'RADIOLOGY' ? 'kiorly.radiology_bookings' : product === 'DENTAL' ? 'dental.marketplace' : atHome ? 'kiorly.home_visits' : 'kiorly.marketplace';
    await this.flags.assertEnabled(key, { market: MARKET });
  }
  private async who(w: Who): Promise<string | null> {
    if (!w.dependantId) return null;
    const d = await this.prisma.dependant.findFirst({ where: { id: w.dependantId, guardianSub: w.sub, deletedAt: null } });
    if (!d) throw forbidden('NOT_GUARDIAN', 'Not a guardian of this dependant');
    return d.id;
  }
  /** The organisation-local pseudonym (the same derivation as Health Passport shares and Radiology bookings). */
  private ref(t: ProviderTarget, sub: string, dependantId: string | null) { return kiorlyPatientRef(sub, dependantId, t.registrationId ?? CLINIC_HOST, t.product); }
  /** Providers this patient has a confirmed booking with (forms, plans and programmes are read from these). */
  private async mine(sub: string, dependantId: string | null, product?: VerticalProduct) {
    const rows = await (await this.store.vb()).findMany({ where: { sub, dependantId, status: 'CONFIRMED', ...(product ? { product } : {}) }, orderBy: { startsAt: 'desc' } });
    const seen = new Map<string, { t: ProviderTarget; name: string }>();
    for (const r of rows) { const t = { product: r.product as VerticalProduct, registrationId: r.registrationId, orgRef: r.orgRef }; seen.set(providerIdOf(t), { t, name: r.providerName }); }
    return [...seen.entries()].map(([providerId, v]) => ({ providerId, ...v }));
  }
  /** Reads across providers never fail as a whole: one provider down or switched off shows as `unavailable` (with the code) and the others still answer. */
  private async each<T>(list: { providerId: string; t: ProviderTarget; name: string }[], f: (t: ProviderTarget) => Promise<T>) {
    return Promise.all(list.map(async (x) => {
      try { return { providerId: x.providerId, product: x.t.product, providerName: x.name, ...(await f(x.t)) }; }
      catch (e) {
        const code = e instanceof VerticalPortError ? (e.transient ? 'VERTICAL_UNAVAILABLE' : e.code) : 'VERTICAL_UNAVAILABLE';
        if (!(e instanceof VerticalPortError)) this.log.warn(`read ${x.t.product}: ${(e as Error).message}`);
        return { providerId: x.providerId, product: x.t.product, providerName: x.name, unavailable: code };
      }
    }));
  }

  // ── S01 online self-booking ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  async listProviders(product: VerticalProduct) {
    await this.gate(product, product === 'NURSE');
    return (await this.providers(product)).map((p) => ({ providerId: providerIdOf(p), product: p.product, name: p.name, nameAr: p.nameAr, area: p.area, areaAr: p.areaAr, homeVisits: p.homeVisits, timezone: p.timezone }));
  }
  async services(providerId: string) {
    const { t } = await this.target(providerId);
    const list = (await this.port.services(t).catch((e) => this.err(e))).filter((s) => s.selfBookable);
    return list;
  }
  async slots(providerId: string, serviceRef: string, from?: string, to?: string) {
    const { t, p } = await this.target(providerId);
    const svc = (await this.port.services(t).catch((e) => this.err(e))).find((s) => s.serviceRef === serviceRef && s.selfBookable);
    if (!svc) throw notFound('SERVICE_NOT_FOUND', 'This service cannot be booked online');
    await this.gate(t.product, svc.atHome);
    const f = from && !Number.isNaN(Date.parse(from)) ? new Date(from) : new Date();
    const end = to && !Number.isNaN(Date.parse(to)) ? new Date(to) : new Date(f.getTime() + 14 * 86_400_000);
    if (end.getTime() - f.getTime() > 31 * 86_400_000 || end <= f) throw badRequest('RANGE_INVALID', 'Ask for at most 31 days');
    const slots = await this.port.slots(t, serviceRef, f.toISOString(), end.toISOString()).catch((e) => this.err(e));
    return { timezone: p.timezone, service: svc, days: slotsByDay(slots, p.timezone) };
  }
  async hold(w: Who, b: { providerId: string; serviceRef: string; startsAt: string; endsAt: string; clinicianRef?: string }, key: string) {
    const dependantId = await this.who(w);
    const { t, p } = await this.target(b.providerId);
    const svc = (await this.port.services(t).catch((e) => this.err(e))).find((s) => s.serviceRef === b.serviceRef && s.selfBookable);
    if (!svc) throw notFound('SERVICE_NOT_FOUND', 'This service cannot be booked online');
    await this.gate(t.product, svc.atHome);
    const ok = checkSlotRequest(b.startsAt, b.endsAt);
    if (ok !== 'OK') throw badRequest(ok, 'Pick one of the offered times');
    const holdRef = holdRefOf({ sub: w.sub, dependantId, providerId: b.providerId, serviceRef: b.serviceRef, startsAt: b.startsAt, key });
    const existing = await (await this.store.vb()).findUnique({ where: { holdRef } });
    if (existing) return this.view(existing);
    const h = await this.port.createHold(t, { holdRef, serviceRef: b.serviceRef, startsAt: b.startsAt, endsAt: b.endsAt, ...(b.clinicianRef ? { clinicianRef: b.clinicianRef } : {}), patientRef: this.ref(t, w.sub, dependantId), channel: 'KIORLY_APP' }).catch((e) => this.err(e));
    const create = {
      id: newId('kx_vb_'), sub: w.sub, dependantId, product: t.product, registrationId: t.registrationId, orgRef: t.orgRef, providerName: p.name, serviceRef: svc.serviceRef, serviceName: svc.name,
      startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), holdRef, holdId: h.holdId, status: h.status, expiresAt: new Date(h.expiresAt), bookingRef: h.bookingRef ?? null,
      depositRequiredMinor: h.depositRequiredMinor ?? null, currency: h.currency ?? svc.currency,
    };
    // A retry racing itself (same Idempotency-Key, two requests in flight) loses the insert on the unique holdRef: the booking exists, so answer with it (W532, red-first in vertical-booking-g6).
    const row = await (await this.store.vb()).upsert({ where: { holdRef }, update: {}, create }).catch(async (e: { code?: string }) => {
      const won = e?.code === 'P2002' ? await (await this.store.vb()).findUnique({ where: { holdRef } }) : null;
      if (!won) throw e;
      return won;
    });
    return this.view(row);
  }
  private async own(sub: string, id: string) {
    const r = await (await this.store.vb()).findFirst({ where: { id, sub } });
    if (!r) throw notFound('BOOKING_NOT_FOUND', 'Unknown booking');
    return { r, t: { product: r.product as VerticalProduct, registrationId: r.registrationId, orgRef: r.orgRef } };
  }
  async confirm(sub: string, id: string) {
    const { r, t } = await this.own(sub, id);
    if (r.status === 'CONFIRMED') return this.view(r);
    if (r.status !== 'HELD') throw conflict(r.status === 'EXPIRED' ? 'HOLD_EXPIRED' : 'SLOT_UNAVAILABLE', 'This time is no longer held; pick another');
    try {
      const h = await this.port.confirmHold(t, r.holdId);
      return this.view(await (await this.store.vb()).update({ where: { id }, data: { status: h.status, bookingRef: h.bookingRef ?? r.bookingRef, depositRequiredMinor: h.depositRequiredMinor ?? r.depositRequiredMinor, currency: h.currency ?? r.currency } }));
    } catch (e) {
      if (e instanceof VerticalPortError && (e.code === 'HOLD_EXPIRED' || e.code === 'SLOT_UNAVAILABLE')) await (await this.store.vb()).update({ where: { id }, data: { status: e.code === 'HOLD_EXPIRED' ? 'EXPIRED' : 'RELEASED' } });
      return this.err(e);
    }
  }
  /** Release a hold or cancel through the provider's hold route; the local row moves first so the patient's choice stands even if the provider is down (best effort, logged). */
  async release(sub: string, id: string) {
    const { r, t } = await this.own(sub, id);
    if (r.status === 'RELEASED' || r.status === 'EXPIRED') return this.view(r);
    const row = await (await this.store.vb()).update({ where: { id }, data: { status: 'RELEASED' } });
    await this.port.releaseHold(t, r.holdId).catch((e) => this.log.warn(`release ${id} not delivered: ${(e as Error).message}`));
    return this.view(row);
  }
  async bookings(sub: string) {
    await (await this.store.vb()).updateMany({ where: { sub, status: 'HELD', expiresAt: { lte: new Date() } }, data: { status: 'EXPIRED' } });
    const rows = await (await this.store.vb()).findMany({ where: { sub, status: { in: ['HELD', 'CONFIRMED'] } }, orderBy: { startsAt: 'asc' } });
    return { items: rows.map((r) => this.view(r)) };
  }
  private view(r: { id: string; product: string; registrationId: string | null; orgRef: string; providerName: string; serviceRef: string; serviceName: string; startsAt: Date; endsAt: Date; status: string; expiresAt: Date; bookingRef: string | null; depositRequiredMinor: number | null; currency: string | null; dependantId: string | null }) {
    const status = r.status === 'HELD' && r.expiresAt.getTime() <= Date.now() ? 'EXPIRED' : r.status;
    return { id: r.id, providerId: providerIdOf({ product: r.product as VerticalProduct, registrationId: r.registrationId, orgRef: r.orgRef }), product: r.product, providerName: r.providerName, serviceRef: r.serviceRef, serviceName: r.serviceName,
      startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), status, holdExpiresAt: status === 'HELD' ? r.expiresAt.toISOString() : null, bookingRef: r.bookingRef,
      deposit: r.depositRequiredMinor ? { amountMinor: r.depositRequiredMinor, currency: r.currency, charged: false } : null, dependantId: r.dependantId };
  }

  // ── S03 forms and T02 outcome questionnaires ────────────────────────────────────────────────────────────────────────────────────────────────────
  async formsDue(w: Who) {
    const dependantId = await this.who(w);
    const list = await this.mine(w.sub, dependantId);
    const items = await this.each(list, async (t) => ({ forms: (await this.port.formsDue(t, this.ref(t, w.sub, dependantId))).map((f) => ({ ...f, ...(f.scores ? { trend: outcomeTrend(f.scores) } : {}) })) }));
    return { items };
  }
  async formTemplate(providerId: string, templateRef: string) {
    const { t } = await this.target(providerId);
    return this.port.formTemplate(t, templateRef).catch((e) => this.err(e));
  }
  async submitForm(w: Who, providerId: string, templateRef: string, b: { version: number; answers: unknown; signedName?: string }) {
    const dependantId = await this.who(w);
    const { t } = await this.target(providerId);
    const tp = await this.port.formTemplate(t, templateRef).catch((e) => this.err(e));
    if (tp.version !== b.version) throw conflict('FORM_CHANGED', 'The form changed; reload it');
    const v = validateAnswers(tp, b.answers);
    if (!v.ok) throw badRequest('ANSWER_INVALID', 'Check the highlighted answer', { field: v.field, reason: v.reason });
    if (tp.requiresSignature && !(b.signedName && b.signedName.trim().length >= 2)) throw badRequest('SIGNATURE_REQUIRED', 'Type your full name to sign');
    const r = await this.port.submitForm(t, templateRef, { version: tp.version, patientRef: this.ref(t, w.sub, dependantId), answers: v.answers, ...(b.signedName ? { signedName: b.signedName.trim().slice(0, 120) } : {}), wordingSha256: tp.wordingSha256, channel: 'KIORLY_APP', submittedAt: new Date().toISOString() }).catch((e) => this.err(e));
    await this.prisma.verticalFormReceipt.upsert({ where: { product_orgRef_submissionId: { product: t.product, orgRef: t.orgRef, submissionId: r.submissionId } }, update: {}, create: {
      id: newId('kx_vf_'), sub: w.sub, dependantId, product: t.product, registrationId: t.registrationId, orgRef: t.orgRef, templateRef, version: tp.version, submissionId: r.submissionId, answersSha256: r.answersSha256,
      score: r.score ? Math.round(r.score.score) : null, scoreMax: r.score ? Math.round(r.score.max) : null } });
    return { submissionId: r.submissionId, answersSha256: r.answersSha256, ...(r.score ? { score: r.score } : {}) };
  }

  // ── S16 plans ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  async plans(w: Who) {
    const dependantId = await this.who(w);
    const list = await this.mine(w.sub, dependantId);
    // Dental plans in the app wait for counsel's sign-off (launch-locked dental.patient_app): while it is off a Dental provider shows "not available yet", the others still answer
    const dentalOn = !list.some((x) => x.t.product === 'DENTAL') || (await this.flags.isEnabled('dental.patient_app', { market: MARKET }));
    const items = await this.each(list, async (t) => {
      if (t.product === 'DENTAL' && !dentalOn) throw new VerticalPortError('NOT_YET_AVAILABLE', 'dental plans in the app await sign-off', false, 403, { key: 'dental.patient_app' });
      return { plans: (await this.port.plans(t, this.ref(t, w.sub, dependantId))).map((p) => ({ ...p, sessions: sessionsLeft(p), acceptable: acceptability(p) })) };
    });
    return { items };
  }
  async acceptPlan(w: Who, providerId: string, planRef: string, b: { planVersion: number; estimateSha256: string }) {
    await this.flags.assertEnabled('kiorly.patient_plan_acceptance', { market: MARKET });
    const dependantId = await this.who(w);
    const { t } = await this.target(providerId);
    if (t.product === 'DENTAL') await this.flags.assertEnabled('dental.patient_app', { market: MARKET }); // counsel gate on Dental plans in the app
    const patientRef = this.ref(t, w.sub, dependantId);
    const plan = (await this.port.plans(t, patientRef).catch((e) => this.err(e))).find((p) => p.planRef === planRef);
    if (!plan) throw notFound('PLAN_NOT_FOUND', 'Unknown plan');
    if (plan.version !== b.planVersion || plan.estimateSha256 !== b.estimateSha256) throw conflict('PLAN_CHANGED', 'The plan or the estimate changed since you read it; review it again');
    const ok = acceptability(plan);
    if (ok !== 'OK') throw conflict(ok, 'This plan cannot be accepted in the app');
    const acceptedAt = new Date();
    await this.port.acceptPlan(t, planRef, { planVersion: plan.version, estimateSha256: plan.estimateSha256, acceptedAt: acceptedAt.toISOString(), patientRef }).catch((e) => this.err(e));
    await this.prisma.verticalPlanAcceptance.upsert({ where: { product_orgRef_planRef_planVersion_sub: { product: t.product, orgRef: t.orgRef, planRef, planVersion: plan.version, sub: w.sub } }, update: {}, create: {
      id: newId('kx_vp_'), sub: w.sub, dependantId, product: t.product, registrationId: t.registrationId, orgRef: t.orgRef, planRef, planVersion: plan.version, estimateSha256: plan.estimateSha256, acceptedAt } });
    return { planRef, planVersion: plan.version, estimateSha256: plan.estimateSha256, acceptedAt: acceptedAt.toISOString() };
  }

  // ── T03 home exercise programmes ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  private localDate(tz: string, at = new Date()) { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at); }
  async programmes(w: Who) {
    const dependantId = await this.who(w);
    const list = await this.mine(w.sub, dependantId, 'PHYSIO');
    const items = await this.each(list, async (t) => ({ programmes: (await this.port.programmes(t, this.ref(t, w.sub, dependantId))).map((p) => { const d = this.localDate(p.timezone); return { ...p, date: d, today: today(p, d), adherence: adherence(p, d) }; }) }));
    return { items };
  }
  async tick(w: Who, providerId: string, programmeRef: string, b: { date: string; exerciseRef: string; done: number }, key: string) {
    const dependantId = await this.who(w);
    const { t } = await this.target(providerId);
    const patientRef = this.ref(t, w.sub, dependantId);
    const p = (await this.port.programmes(t, patientRef).catch((e) => this.err(e))).find((x) => x.programmeRef === programmeRef);
    if (!p) throw notFound('PROGRAMME_NOT_FOUND', 'Unknown programme');
    const d = this.localDate(p.timezone);
    const ok = checkTick(p, b, d);
    if (ok !== 'OK') throw badRequest(ok, 'This exercise cannot be ticked for that day');
    const tickRef = 'kxt_' + createHash('sha256').update([w.sub, dependantId ?? '', providerId, programmeRef, b.date, b.exerciseRef, key].join('|')).digest('base64url').slice(0, 40);
    await this.port.logAdherence(t, programmeRef, { patientRef, date: b.date, exerciseRef: b.exerciseRef, done: b.done, tickRef }).catch((e) => this.err(e));
    const after = (await this.port.programmes(t, patientRef).catch((e) => this.err(e))).find((x) => x.programmeRef === programmeRef)!;
    return { today: today(after, d), adherence: adherence(after, d) };
  }

  // ── N04 family view ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  async invite(ownerSub: string, b: { phone: string; days: number; scopes?: string[] }) {
    const phone = b.phone.replace(/[\s-]/g, '');
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw badRequest('INVALID_PHONE', 'Use the international format, for example +201001234567');
    if (!Number.isInteger(b.days) || b.days < 1 || b.days > FAMILY_MAX_DAYS) throw badRequest('INVALID_DAYS', `Between 1 and ${FAMILY_MAX_DAYS} days`);
    const member = await this.prisma.patientProfile.findFirst({ where: { phone, deletedAt: null }, select: { sub: true } });
    // The same answer whether or not the number has a Kiorly account (no account discovery); a grant is only created for an existing account.
    const masked = `${phone.slice(0, 4)}****${phone.slice(-2)}`;
    if (!member || member.sub === ownerSub) return { status: 'INVITED', memberPhoneMasked: masked };
    const open = await this.prisma.careFamilyGrant.findFirst({ where: { ownerSub, memberSub: member.sub, status: { in: ['PENDING', 'ACTIVE'] } } });
    if (!open) await this.prisma.careFamilyGrant.create({ data: { id: newId('kx_cf_'), ownerSub, memberSub: member.sub, memberPhoneMasked: masked, scope: 'VIEW', scopes: [...new Set(b.scopes ?? [])], status: 'PENDING', expiresAt: new Date(Date.now() + b.days * 86_400_000) } });
    return { status: 'INVITED', memberPhoneMasked: masked };
  }
  async grants(sub: string) {
    const now = new Date();
    const [given, received] = await Promise.all([
      this.prisma.careFamilyGrant.findMany({ where: { ownerSub: sub, status: { in: ['PENDING', 'ACTIVE'] }, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.careFamilyGrant.findMany({ where: { memberSub: sub, status: { in: ['PENDING', 'ACTIVE'] }, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' } }),
    ]);
    const names = new Map((await this.prisma.patientProfile.findMany({ where: { sub: { in: received.map((g) => g.ownerSub) } }, select: { sub: true, nameEn: true, nameAr: true } })).map((p) => [p.sub, p]));
    return {
      given: given.map((g) => ({ id: g.id, memberPhoneMasked: g.memberPhoneMasked, scope: g.scope, status: g.status, expiresAt: g.expiresAt.toISOString() })),
      received: received.map((g) => ({ id: g.id, ownerName: names.get(g.ownerSub)?.nameEn ?? null, ownerNameAr: names.get(g.ownerSub)?.nameAr ?? null, scope: g.scope, status: g.status, expiresAt: g.expiresAt.toISOString() })),
    };
  }
  async acceptGrant(sub: string, id: string) {
    const r = await this.prisma.careFamilyGrant.updateMany({ where: { id, memberSub: sub, status: 'PENDING', expiresAt: { gt: new Date() } }, data: { status: 'ACTIVE', acceptedAt: new Date() } });
    if (!r.count) throw notFound('GRANT_NOT_FOUND', 'This invitation is no longer open');
    return { id, status: 'ACTIVE' };
  }
  /** The owner revokes, or the member leaves; either ends the grant at once. */
  async endGrant(sub: string, id: string) {
    const r = await this.prisma.careFamilyGrant.updateMany({ where: { id, OR: [{ ownerSub: sub }, { memberSub: sub }], status: { in: ['PENDING', 'ACTIVE'] } }, data: { status: 'REVOKED', revokedAt: new Date() } });
    if (!r.count) throw notFound('GRANT_NOT_FOUND', 'Unknown grant');
    return { id, status: 'REVOKED' };
  }
  async familyView(memberSub: string, grantId: string) {
    const g = await this.prisma.careFamilyGrant.findUnique({ where: { id: grantId } });
    if (!g || !familyMay({ ...g, scope: g.scope as 'VIEW', status: g.status as 'ACTIVE' }, memberSub, 'VIEW')) throw notFound('GRANT_NOT_FOUND', 'You do not have access to this care');
    const list = await this.mine(g.ownerSub, null, 'NURSE');
    const owner = await this.prisma.patientProfile.findUnique({ where: { sub: g.ownerSub }, select: { nameEn: true, nameAr: true } });
    const items = await this.each(list, async (t) => this.port.familyView(t, this.ref(t, g.ownerSub, null), g.id));
    return { owner: { name: owner?.nameEn ?? null, nameAr: owner?.nameAr ?? null }, scope: g.scope, expiresAt: g.expiresAt.toISOString(), items };
  }
}
