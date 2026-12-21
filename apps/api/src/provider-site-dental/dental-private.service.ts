import { allowedSections, canStartPayment, ledgerOf, planForView, type Ledger, type PlanVersion, type PrivateActor, type PrivateSection } from './dental-site-core';
import { DentalBackendError, type AppointmentSnap, type DentalBackend, type DentalTarget, type PatientConsentRow, type PatientImageRow, type PatientSession, type SiteScope } from './dental-site.ports';

export class PrivateError extends Error { constructor(readonly code: 'NOT_LINKED' | 'FORBIDDEN' | 'PLAN_NOT_FOUND' | 'PAYMENT_REFUSED' | 'PRACTICE_NOT_CONNECTED' | 'GRANT_EXPIRED' | 'SELF_ONLY', message: string, readonly detail?: Record<string, unknown>) { super(message); } }

export interface PrivateCaller {
  /** The signed-in Kiorly account (trusted origin). */
  sub: string;
  /** Set when the caller acts for another patient under a delegation. The patient's own account is then `onBehalfOfSub`. */
  onBehalfOfSub?: string;
}
export interface PlanOverview { planId: string; versions: Array<ReturnType<typeof planForView>>; ledger: Ledger | null }
export interface PrivateOverview {
  actor: 'SELF' | 'DELEGATE'; sections: PrivateSection[];
  plans?: PlanOverview[]; ledgers?: Ledger[]; nextAppointment?: AppointmentSnap | null; appointments?: AppointmentSnap[]; sessions?: PatientSession[]; consents?: PatientConsentRow[]; images?: PatientImageRow[];
  /** Sections the practice system cannot return yet (not wired). Named, never silently empty. */
  unavailable: string[];
}

/**
 * The private dental experience: authorised plan versions, sessions, next appointment, consents, approved images, instalments, paid and outstanding totals.
 * It is served on the trusted Kiorly origin (never inside a public provider site) and keeps three rules: every read is bound to the verified patient and the site's practice;
 * a delegate sees only the sections the patient granted (a payer sees money, not clinical content); and money is computed from the practice's own payment facts, never from the client.
 */
export class DentalPrivateService {
  constructor(private readonly backend: DentalBackend, private readonly now: () => Date) {}

  private async resolve(scope: SiteScope, c: PrivateCaller): Promise<{ t: DentalTarget; patientRef: string; actor: PrivateActor }> {
    const t = await this.backend.scope(scope);
    if (!t) throw new PrivateError('PRACTICE_NOT_CONNECTED', 'No dental practice is connected to this site');
    const patientSub = c.onBehalfOfSub ?? c.sub;
    const patientRef = await this.backend.patientRef(t, patientSub);
    if (!patientRef) throw new PrivateError('NOT_LINKED', 'This account is not linked to a patient record at this practice');
    if (!c.onBehalfOfSub || c.onBehalfOfSub === c.sub) return { t, patientRef, actor: { kind: 'SELF' } };
    const g = await this.backend.delegateScopes(t, patientRef, c.sub);
    // Wrong person, revoked grant or expired grant all answer the same: nothing.
    if (!g) throw new PrivateError('FORBIDDEN', 'You are not allowed to act for this patient');
    if (g.expiresAt && Date.parse(g.expiresAt) <= this.now().getTime()) throw new PrivateError('GRANT_EXPIRED', 'The permission to act for this patient has ended');
    return { t, patientRef, actor: { kind: 'DELEGATE', scopes: g.scopes } };
  }
  private branchOk(scope: SiteScope, a: AppointmentSnap): boolean { return !scope.branchId || a.branchId === scope.branchId; }

  async overview(scope: SiteScope, c: PrivateCaller): Promise<PrivateOverview> {
    const { t, patientRef, actor } = await this.resolve(scope, c);
    const sec = allowedSections(actor);
    const out: PrivateOverview = { actor: actor.kind, sections: [...sec], unavailable: [] };
    const safe = async <T>(name: string, f: () => Promise<T>): Promise<T | undefined> => { try { return await f(); } catch (e) { if (e instanceof DentalBackendError && e.code === 'NOT_WIRED') { out.unavailable.push(name); return undefined; } throw e; } };
    const needPlans = sec.has('plan') || sec.has('ledger');
    const [versions, payments] = needPlans ? await Promise.all([this.backend.plans(t, patientRef), sec.has('ledger') ? this.backend.payments(t, patientRef) : Promise.resolve([])]) : [[] as PlanVersion[], []];
    const planIds = [...new Set(versions.map((v) => v.planId))].sort();
    if (sec.has('plan')) out.plans = planIds.map((id) => ({ planId: id, versions: versions.filter((v) => v.planId === id).sort((a, b) => a.version - b.version).map((v) => planForView(v, true)), ledger: sec.has('ledger') ? ledgerOf(id, versions, payments) : null }));
    if (sec.has('ledger')) out.ledgers = planIds.map((id) => ledgerOf(id, versions, payments));
    if (sec.has('appointments')) {
      const all = (await this.backend.appointments(t, patientRef)).filter((a) => this.branchOk(scope, a) && a.state !== 'CANCELLED');
      out.appointments = all.sort((a, b) => a.start.localeCompare(b.start));
      out.nextAppointment = out.appointments.find((a) => (a.state === 'CONFIRMED' || a.state === 'HELD') && Date.parse(a.start) > this.now().getTime()) ?? null;
    }
    if (sec.has('sessions')) out.sessions = await safe('sessions', () => this.backend.sessions(t, patientRef));
    if (sec.has('consents')) out.consents = await safe('consents', () => this.backend.consents(t, patientRef));
    // Only images the practice approved for the patient to see; nothing here is a public URL.
    if (sec.has('images')) { const imgs = await safe('images', () => this.backend.images(t, patientRef)); if (imgs) out.images = imgs.filter((i) => i.approvedForPatient); }
    return out;
  }

  /** Only the patient agrees to or declines a plan version: a payer or a delegate never gives clinical consent. */
  async decidePlan(scope: SiteScope, c: PrivateCaller, i: { planId: string; version: number; decision: 'ACCEPT' | 'DECLINE'; key: string }): Promise<{ plan: PlanVersion; ledger: Ledger }> {
    const { t, patientRef, actor } = await this.resolve(scope, c);
    if (actor.kind !== 'SELF') throw new PrivateError('SELF_ONLY', 'Only the patient can accept or decline a treatment plan');
    const versions = await this.backend.plans(t, patientRef);
    const v = versions.find((x) => x.planId === i.planId && x.version === i.version);
    if (!v) throw new PrivateError('PLAN_NOT_FOUND', 'Plan not found');
    const plan = await this.backend.decidePlan(t, { patientRef, planId: i.planId, version: i.version, decision: i.decision, key: i.key });
    const [vs, ps] = await Promise.all([this.backend.plans(t, patientRef), this.backend.payments(t, patientRef)]);
    return { plan, ledger: ledgerOf(i.planId, vs, ps) };
  }

  /** Pay a deposit or an instalment. A delegate needs the PAY scope; the amount is checked against the server's figure and the practice charges it exactly once per key. */
  async pay(scope: SiteScope, c: PrivateCaller, i: { planId: string; amountMinor: number; key: string }): Promise<{ paymentId: string; status: string; payUrl: string | null; ledger: Ledger }> {
    const { t, patientRef, actor } = await this.resolve(scope, c);
    if (actor.kind === 'DELEGATE' && !actor.scopes.includes('PAY')) throw new PrivateError('FORBIDDEN', 'You are not allowed to pay for this patient');
    const [vs, ps] = await Promise.all([this.backend.plans(t, patientRef), this.backend.payments(t, patientRef)]);
    if (!vs.some((v) => v.planId === i.planId)) throw new PrivateError('PLAN_NOT_FOUND', 'Plan not found');
    const ledger = ledgerOf(i.planId, vs, ps);
    const pending = vs.filter((v) => v.planId === i.planId && v.state === 'PROPOSED').sort((a, b) => b.version - a.version)[0] ?? null;
    const d = canStartPayment(ledger, pending, i.amountMinor);
    if (!d.ok) throw new PrivateError('PAYMENT_REFUSED', 'That payment cannot be started', { code: d.code, outstandingMinor: ledger.outstandingMinor });
    try {
      const r = await this.backend.startPayment(t, { patientRef, planId: i.planId, amountMinor: i.amountMinor, payerSub: c.sub, key: i.key });
      const ps2 = await this.backend.payments(t, patientRef);
      return { ...r, ledger: ledgerOf(i.planId, vs, ps2) };
    } catch (e) {
      if (e instanceof DentalBackendError) throw new PrivateError('PAYMENT_REFUSED', e.message, { code: e.code });
      throw e;
    }
  }
}
