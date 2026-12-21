import { MARKETPLACE_OWNED_ACCESS, type MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { Injectable, Inject } from '@nestjs/common';
import { badRequest, forbidden } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { kiorlyPatientRef } from '@kiorly/platform/passport/passport-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { isVerticalProduct, type VerticalProduct } from './vertical-core';

const MARKET = 'EG';
const CLINIC_HOST = 'kiorly-clinic';
export const VERTICAL_EVENT_TYPES: ReadonlySet<string> = new Set(['VerticalBookingHeld', 'VerticalBookingHoldResolved', 'FormSubmitted', 'InsuranceClaimStateChanged', 'SerialDispensed', 'AssessmentScored', 'VerticalVisitOutcome']);
/** Patient reliability (contracts 1.65.0): the attended / no-show / late-cancel / payment outcome of a Kiorly vertical booking, applied by the reliability module when it is registered. */
import type { VisitOutcomeHandler } from '@kiorly/platform/common/ports/visit-outcome.port';
export type { VisitOutcomeHandler };
/** Which vertical products a signed source may speak for (a Dental source never speaks for Radiology, the Clinic only for its Nurse and Physio organisations). */
const PRODUCTS_OF: Record<string, readonly string[]> = { dental: ['DENTAL'], radiology: ['RADIOLOGY'], kiorly: ['NURSE', 'PHYSIO', 'CLINIC'], pharmacy: ['PHARMACY'] };
export type VerticalSource = { source: string; registrationId: string | null };
export type GrantCaller = { product: string; orgRef: string };
const ISO = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);

/**
 * Wave 2 (contracts 1.59.0, flag kiorly.vertical_events): Kiorly consumes the six cross-product vertical events (1.56.0). Each answers APPLIED when it moved a patient-facing
 * read model (a hold or booking the patient made in the Kiorly app; a form receipt for a patient matched by their organisation-local key) and IGNORED otherwise; the webhook
 * receipt keeps the redacted envelope either way, so nothing is dead-lettered. Never stores answers, scores, claim amounts or clinical content.
 * Also (contracts 1.58.0, flag kiorly.vertical_grant_verify) the family-grant check a product makes before it answers the family view.
 */
@Injectable()
export class VerticalEventsService {
  private outcomeHandler?: VisitOutcomeHandler;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, @Inject(MARKETPLACE_OWNED_ACCESS) private readonly marketAccess: MarketplaceOwnedAccess) {}
  /** The reliability module registers here so verticals never depend on it. */
  onVisitOutcome(h: VisitOutcomeHandler) { this.outcomeHandler = h; }

  /** The vertical product named by the event, when the signed source may speak for it. */
  private productOf(src: VerticalSource, data: Record<string, any>): VerticalProduct | null {
    const p = String(data.product ?? '');
    return isVerticalProduct(p) && (PRODUCTS_OF[src.source] ?? []).includes(p) ? p : null;
  }
  private target(src: VerticalSource, product: VerticalProduct, data: Record<string, any>) {
    const orgRef = typeof data.orgRef === 'string' && data.orgRef.length <= 80 ? data.orgRef : null;
    if (!orgRef) return null;
    return { product, registrationId: product === 'NURSE' || product === 'PHYSIO' ? null : src.registrationId, orgRef };
  }

  async apply(type: string, data: Record<string, any>, src: VerticalSource): Promise<'APPLIED' | 'IGNORED'> {
    if (!(await this.flags.isEnabled('kiorly.vertical_events', { market: MARKET }))) return 'IGNORED';
    if (type === 'SerialDispensed' || type === 'InsuranceClaimStateChanged' || type === 'AssessmentScored') return 'IGNORED'; // no patient-facing read model in Kiorly yet: recorded only
    const product = this.productOf(src, data);
    if (!product) return 'IGNORED';
    const t = this.target(src, product, data);
    if (!t) return 'IGNORED';
    if (type === 'VerticalBookingHeld') return this.held(t, data);
    if (type === 'VerticalBookingHoldResolved') return this.resolved(t, data);
    if (type === 'FormSubmitted') return this.form(t, data);
    if (type === 'VerticalVisitOutcome') return this.outcomeHandler ? this.outcomeHandler({ ...t, data }) : 'IGNORED';
    return 'IGNORED';
  }

  private booking(t: { product: string; registrationId: string | null; orgRef: string }, holdId: unknown) {
    if (typeof holdId !== 'string' || !holdId || holdId.length > 128) return null;
    return this.marketAccess.verticalBooking().findFirst({ where: { holdId, product: t.product, registrationId: t.registrationId, orgRef: t.orgRef } });
  }
  private async held(t: { product: string; registrationId: string | null; orgRef: string }, d: Record<string, any>) {
    if (String(d.channel) !== 'KIORLY_APP') return 'IGNORED'; // a desk or widget hold is not the patient's Kiorly booking
    const b = await this.booking(t, d.holdId);
    const exp = ISO(d.holdExpiresAt);
    if (!b || b.status !== 'HELD' || !exp) return 'IGNORED';
    await this.marketAccess.verticalBooking().update({ where: { id: b.id }, data: { expiresAt: exp, ...(Number.isInteger(d.depositRequiredMinor) && d.depositRequiredMinor >= 0 ? { depositRequiredMinor: d.depositRequiredMinor } : {}), ...(typeof d.currency === 'string' && /^[A-Z]{3}$/.test(d.currency) ? { currency: d.currency } : {}) } });
    return 'APPLIED';
  }
  private async resolved(t: { product: string; registrationId: string | null; orgRef: string }, d: Record<string, any>) {
    const b = await this.booking(t, d.holdId);
    const outcome = d.outcome as string;
    if (!b || !['CONFIRMED', 'EXPIRED', 'RELEASED'].includes(outcome)) return 'IGNORED';
    // allowed moves: HELD -> any outcome; CONFIRMED -> RELEASED (the provider cancelled); a final state never moves back
    if (!(b.status === 'HELD' || (b.status === 'CONFIRMED' && outcome === 'RELEASED'))) return 'IGNORED';
    await this.marketAccess.verticalBooking().update({ where: { id: b.id }, data: { status: outcome, ...(outcome === 'CONFIRMED' && typeof d.bookingRef === 'string' && d.bookingRef.length <= 128 ? { bookingRef: d.bookingRef } : {}) } });
    return 'APPLIED';
  }
  /** The patient is the one whose organisation-local key matches, among people with a booking at that organisation (no key is ever reversed). */
  private async patientOf(t: { product: string; registrationId: string | null; orgRef: string }, patientRef: unknown) {
    if (typeof patientRef !== 'string' || !patientRef.startsWith('kxpr_')) return null;
    const rows = await this.marketAccess.verticalBooking().findMany({ where: { product: t.product, registrationId: t.registrationId, orgRef: t.orgRef }, select: { sub: true, dependantId: true }, distinct: ['sub', 'dependantId'] });
    return rows.find((r) => kiorlyPatientRef(r.sub, r.dependantId, t.registrationId ?? CLINIC_HOST, t.product) === patientRef) ?? null;
  }
  private async form(t: { product: string; registrationId: string | null; orgRef: string }, d: Record<string, any>) {
    if (typeof d.submissionId !== 'string' || !d.submissionId || d.submissionId.length > 128 || typeof d.answersSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(d.answersSha256)) return 'IGNORED';
    const who = await this.patientOf(t, d.patientRef);
    if (!who) return 'IGNORED';
    const r = await this.prisma.verticalFormReceipt.createMany({ skipDuplicates: true, data: [{ id: newId('kx_vf_'), sub: who.sub, dependantId: who.dependantId, product: t.product, registrationId: t.registrationId, orgRef: t.orgRef,
      templateRef: String(d.templateRef ?? '').slice(0, 128), version: Number.isInteger(d.templateVersion) ? d.templateVersion : 1, submissionId: d.submissionId, answersSha256: d.answersSha256, submittedAt: ISO(d.submittedAt) ?? new Date() }] });
    return r.count ? 'APPLIED' : 'IGNORED';
  }

  // ── 1.58.0 family-grant verification (product -> Kiorly) ──────────────────────────────────────────────────────────────────────────────────────
  async verifyGrant(caller: GrantCaller, b: { grantRef?: unknown; orgRef?: unknown; patientRef?: unknown }) {
    await this.flags.assertEnabled('kiorly.vertical_grant_verify', { market: MARKET });
    const grantRef = typeof b.grantRef === 'string' && /^kx_cf_[A-Za-z0-9_-]{4,60}$/.test(b.grantRef) ? b.grantRef : null;
    const orgRef = typeof b.orgRef === 'string' && b.orgRef.length >= 1 && b.orgRef.length <= 80 ? b.orgRef : null;
    const patientRef = typeof b.patientRef === 'string' && b.patientRef.length >= 1 && b.patientRef.length <= 128 ? b.patientRef : null;
    if (!grantRef || !orgRef || !patientRef) throw badRequest('INVALID_REQUEST', 'grantRef (kx_cf_...), orgRef and patientRef are required');
    // the organisation is the authenticated one: Clinic -> its own organisation; Dental and Radiology -> any organisation inside their own registration
    const targets = caller.product === 'CLINIC'
      ? (orgRef === caller.orgRef ? (['NURSE', 'PHYSIO'] as const).map((p) => ({ product: p, registrationId: null as string | null, orgRef })) : null)
      : caller.product === 'DENTAL' || caller.product === 'RADIOLOGY' ? [{ product: caller.product, registrationId: caller.orgRef, orgRef }] : [];
    if (targets === null) throw forbidden('PARTNER_ORG_MISMATCH', 'A partner can only act for its own organisation');
    const now = new Date();
    const unknown = { grantRef, status: 'UNKNOWN' as const, scopes: [] as string[], checkedAt: now.toISOString() };
    const g = await this.prisma.careFamilyGrant.findUnique({ where: { id: grantRef } });
    if (!g) return unknown;
    let match = false;
    for (const t of targets) {
      if (kiorlyPatientRef(g.ownerSub, null, t.registrationId ?? CLINIC_HOST, t.product) !== patientRef) continue;
      if (await this.marketAccess.verticalBooking().findFirst({ where: { sub: g.ownerSub, dependantId: null, product: t.product, registrationId: t.registrationId, orgRef: t.orgRef, status: 'CONFIRMED' }, select: { id: true } })) { match = true; break; }
    }
    if (!match) return unknown; // another patient, an organisation without the owner's care, or a product where this care does not happen: the caller learns nothing more
    const status = g.status === 'REVOKED' ? 'REVOKED' : g.expiresAt.getTime() <= now.getTime() ? 'EXPIRED' : g.status === 'PENDING' ? 'PENDING' : 'ACTIVE';
    return { grantRef, status, scopes: status === 'ACTIVE' ? [g.scope] : [], ...(status === 'ACTIVE' ? { expiresAt: g.expiresAt.toISOString() } : {}), checkedAt: now.toISOString() };
  }
}
