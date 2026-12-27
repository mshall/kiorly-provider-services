import { Inject } from '@nestjs/common';
import { DentalCareService } from '../dental-care/dental-care-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import type { DelegateScope, PaymentRow, PlanState, PlanVersion } from './dental-site-core';
import {
  DentalBackendError, type AppointmentSnap, type DentalBackend, type DentalTarget, type FacilityFacts, type FeedbackRow, type PatientConsentRow, type PatientImageRow, type PatientSession, type SiteScope,
} from './dental-site.ports';
import type { DentalPlane } from './dental-service-plane';

const notWired = (what: string): never => { throw new DentalBackendError('NOT_WIRED', `${what} is not offered by the Kiorly Dental service plane yet`, { what }); };
const PLAN_STATE: Record<string, PlanState> = { PRESENTED: 'PROPOSED', PROPOSED: 'PROPOSED', DRAFT: 'PROPOSED', ACCEPTED: 'ACCEPTED', ACTIVE: 'ACCEPTED', IN_PROGRESS: 'ACCEPTED', COMPLETED: 'ACCEPTED', DECLINED: 'DECLINED', REJECTED: 'DECLINED', CANCELLED: 'CANCELLED', SUPERSEDED: 'SUPERSEDED', REVISED: 'SUPERSEDED' };
const PAY_STATE = (s: string): PaymentRow['status'] => (s === 'SUCCEEDED' || s === 'PARTIALLY_REFUNDED' || s === 'REFUNDED' ? 'CAPTURED' : ['FAILED', 'CANCELED', 'CANCELLED', 'EXPIRED'].includes(s) ? 'FAILED' : 'PENDING');

/**
 * Production backend over what EXISTS today: the identity mapping (scope), the patient's own link to the practice and the Dental service plane behind it (plans, appointments, invoices,
 * instalments, refunds, payments through Kiorly Pay) and the platform's verified feedback.
 * Public facts, availability, holds, confirmation, cancellation and urgent requests go through the practice's website door (V6-B06) when it is configured.
 * What is not offered is NOT faked: without that configuration they throw NOT_WIRED (PRACTICE_SYSTEM_NOT_WIRED); deposits, consents, approved images and plan decisions are always NOT_WIRED,
 * and there are no delegations. The private payment view is limited to what Dental already returns.
 */
export class MarketplaceDentalBackend implements DentalBackend {
  constructor(private readonly db: PrismaService, private readonly care: DentalCareService, private readonly marketReads: Pick<MarketplaceOwnedReads, 'review'>, private readonly plane: DentalPlane | null = null, @Inject(SVC.reviewsPublic) private readonly reviewsPublic?: ServiceHandles['reviewsPublic']) {}

  async scope(site: SiteScope): Promise<DentalTarget | null> {
    const org = await this.db.identityMapping.findFirst({ where: { product: 'KIORLY_DENTAL', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId }, select: { localId: true, sourceOrgRef: true } });
    if (!org) return null;
    const rows = await this.db.identityMapping.findMany({ where: { product: 'KIORLY_DENTAL', status: 'ACTIVE', entityType: 'BRANCH', ...(site.branchId ? { canonicalId: site.branchId } : { sourceOrgRef: org.sourceOrgRef || org.localId }) }, select: { localId: true }, take: 100 });
    return { orgRef: org.sourceOrgRef || org.localId, branchIds: [...new Set(rows.map((r) => r.localId))] };
  }
  // V6-B06: the practice's own door (dental-service-plane.ts). Without it these stay NOT_WIRED, never faked.
  private door(what: string): DentalPlane { return this.plane ?? notWired(what); }
  async facility(t: DentalTarget): Promise<FacilityFacts> { return this.door('the practice profile (team, services, payment options)').facility(t); }
  async resources(t: DentalTarget, branchId: string, from: Date, to: Date) { return this.door('availability by clinician, chair and equipment').resources(t, branchId, from, to); }
  async hold(t: DentalTarget, i: Parameters<DentalBackend['hold']>[1]): Promise<AppointmentSnap> { return this.door('appointment holds').hold(t, i); }
  async confirm(t: DentalTarget, appointmentRef: string): Promise<AppointmentSnap> { return this.door('appointment confirmation').confirm(t, appointmentRef); }
  async cancel(t: DentalTarget, appointmentRef: string, reason: string): Promise<AppointmentSnap> { return this.door('appointment cancellation').cancel(t, appointmentRef, reason); }
  async appointment(t: DentalTarget, appointmentRef: string): Promise<AppointmentSnap | null> { return this.door('appointment lookup').appointment(t, appointmentRef); }
  async submitUrgent(t: DentalTarget, i: Parameters<DentalBackend['submitUrgent']>[1]): Promise<{ triageRef: string }> { return this.door('the urgent triage worklist').submitUrgent(t, i); }
  depositCheckout(): Promise<{ reference: string; expiresAt: string; provider: string }> { return Promise.resolve(notWired('deposit checkout')); }
  refundDeposit(): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'> { return Promise.resolve(notWired('deposit refunds')); }
  async followUpEligible(): Promise<boolean> { return false; }

  async feedback(t: DentalTarget): Promise<FeedbackRow[]> {
    // Already moderated by the platform feedback engine: only VISIBLE rows with a published comment (or stars only), from a booking, an order or a product invitation after a real visit.
    if (!this.reviewsPublic) throw new DentalBackendError('NOT_WIRED', 'the reviewsPublic handle is not wired');
    const answer = await this.reviewsPublic.orgFeedback({ providerType: 'DENTAL', orgRef: t.orgRef, limit: 100 });
    return answer.items.map((r) => ({ feedbackId: r.feedbackId, rating: r.rating, text: r.text, authorLabel: r.authorLabel ?? 'Verified patient', verified: true, state: 'VISIBLE' as const, at: r.createdAt, practitionerRef: null }));
  }

  // ───────────── private experience over the patient's own link ─────────────
  private async link(orgRef: string, patientRef: string) {
    const l = await this.db.dentalLink.findFirst({ where: { orgRef, patientRef, revokedAt: null }, select: { id: true, sub: true } });
    if (!l) throw new DentalBackendError('NOT_LINKED', 'not linked');
    return l;
  }
  async patientRef(t: DentalTarget, sub: string): Promise<string | null> {
    const l = await this.db.dentalLink.findFirst({ where: { sub, orgRef: t.orgRef, revokedAt: null }, orderBy: { createdAt: 'asc' }, select: { patientRef: true } });
    return l?.patientRef ?? null;
  }
  private async homeOf(t: DentalTarget, patientRef: string) {
    const l = await this.link(t.orgRef, patientRef);
    const h = (await this.care.home(l.sub)).items.find((x) => x.linkId === l.id);
    if (!h || h.unavailable) throw new DentalBackendError('UNAVAILABLE', 'the dental practice could not be reached');
    return h;
  }
  async plans(t: DentalTarget, patientRef: string): Promise<PlanVersion[]> {
    // The service plane returns each plan's CURRENT version only; superseded versions are not listed here yet.
    const h = await this.homeOf(t, patientRef);
    return h.plans.map((p) => ({ planId: p.id, version: p.version, state: PLAN_STATE[p.state] ?? 'PROPOSED', items: p.phases.flatMap((ph) => ph.items.map((i) => ({ itemId: i.id, label: i.procedureCode + (i.tooth ? ` #${i.tooth}` : ''), sessions: i.sessionsPlanned, sessionsDone: i.sessionsDone, priceMinor: i.priceMinor ?? 0 }))), totalMinor: p.totalMinor ?? 0, currency: p.currency, proposedAt: '', decidedAt: null, depositRequiredMinor: 0 }));
  }
  async payments(t: DentalTarget, patientRef: string): Promise<PaymentRow[]> {
    const l = await this.link(t.orgRef, patientRef);
    const [inv, pay] = await Promise.all([this.care.invoices(l.sub, l.id).catch(() => ({ invoices: [] })), this.care.payments(l.sub, l.id)]);
    const planOf = new Map(inv.invoices.map((i) => [i.invoiceId, i.planId ?? i.invoiceId]));
    const rows: PaymentRow[] = pay.payments.map((p) => ({ paymentId: p.intentId, planId: planOf.get(p.invoiceId) ?? p.invoiceId, kind: 'INSTALMENT', amountMinor: p.amountMinor, status: PAY_STATE(p.status), payerSub: l.sub, atPlanVersion: 1, instalmentNo: null, dueOn: null, refunds: p.refunds.map((r) => ({ refundId: r.refundId, amountMinor: r.amountMinor, at: r.createdAt, reason: 'REFUND' })), capturedAt: p.createdAt }));
    // Money the practice recorded itself (cash, card at the desk) is part of what was paid: shown as one row so totals match the practice's invoice.
    for (const i of inv.invoices) {
      const online = rows.filter((r) => r.planId === (i.planId ?? i.invoiceId) && r.status === 'CAPTURED').reduce((a, r) => a + r.amountMinor, 0);
      const offline = i.paidMinor - online;
      if (offline > 0) rows.push({ paymentId: `desk-${i.invoiceId}`, planId: i.planId ?? i.invoiceId, kind: 'INSTALMENT', amountMinor: offline, status: 'CAPTURED', payerSub: l.sub, atPlanVersion: 1, instalmentNo: null, dueOn: null, refunds: [], capturedAt: i.issuedAt });
    }
    return rows;
  }
  sessions(): Promise<PatientSession[]> { return Promise.resolve([]); }
  async appointments(t: DentalTarget, patientRef: string): Promise<AppointmentSnap[]> {
    const h = await this.homeOf(t, patientRef);
    return h.appointments.map((a) => ({ appointmentRef: a.id, branchId: '', serviceRef: a.reason, clinicianId: '', chairId: '', equipmentIds: [], start: a.start, end: a.end, state: a.state === 'CANCELLED' ? ('CANCELLED' as const) : a.state === 'COMPLETED' ? ('COMPLETED' as const) : a.state === 'NO_SHOW' ? ('NO_SHOW' as const) : ('CONFIRMED' as const), holdExpiresAt: null, depositPaidMinor: 0 }));
  }
  consents(): Promise<PatientConsentRow[]> { return Promise.resolve(notWired('treatment consents')); }
  images(): Promise<PatientImageRow[]> { return Promise.resolve(notWired('approved images')); }
  decidePlan(): Promise<PlanVersion> { return Promise.resolve(notWired('plan acceptance and declining')); }
  async startPayment(t: DentalTarget, i: { patientRef: string; planId: string; amountMinor: number; payerSub: string; key: string }) {
    const l = await this.link(t.orgRef, i.patientRef);
    const inv = (await this.care.invoices(l.sub, l.id)).invoices.find((x) => (x.planId ?? x.invoiceId) === i.planId);
    if (!inv) throw new DentalBackendError('NOT_FOUND', 'no open invoice for this plan');
    const r = await this.care.startPayment(l.sub, l.id, inv.invoiceId, { method: 'card', amountMinor: i.amountMinor, channel: 'web' }, i.key);
    const url = (r.nextAction as { url?: unknown } | null)?.url;
    return { paymentId: r.intentId, status: 'PENDING' as const, payUrl: typeof url === 'string' ? url : null };
  }
  async delegateScopes(): Promise<{ scopes: DelegateScope[]; expiresAt: string | null } | null> { return null; }
}
