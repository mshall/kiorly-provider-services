import { AdapterGateway, type CallContext } from '../provider-sites/provider-sites-public';
import { ProviderSiteBookingService, type Attribution, type BookingSiteStore } from '../provider-site-booking/provider-site-booking-public';
import { DentalMediaConsentPort, DentalMediaService } from './dental-site-media';
import { DentalPrivateService } from './dental-private.service';
import { DentalSiteAdapter } from './dental-site.adapter';
import { DentalSiteService } from './dental-site.service';
import { checkSchedule, refundedOf, type DBooking, type DChair, type DClinician, type DEquipment, type DelegateScope, type DentalResources, type PaymentRow, type PlanVersion, type Window } from './dental-site-core';
import {
  DentalBackendError, type AppointmentSnap, type DentalBackend, type DentalService, type DentalSiteDeps, type DentalTarget, type FacilityFacts, type FeedbackRow, type MediaPurgePort, type PatientConsentRow, type PatientImageRow, type PatientSession, type SiteScope,
} from './dental-site.ports';
import { MemoryDentalStore } from './memory-store';

/** Synthetic fixtures for the Dental adapter: fictional practices and patients only. */
export const T0 = new Date('2026-12-21T10:00:00Z'); // a Monday, 10:00
export const SITE_A: SiteScope = { siteId: 'site-a', organizationId: 'org-a', branchId: null };
export const SITE_A_B2: SiteScope = { siteId: 'site-a-b2', organizationId: 'org-a', branchId: 'b2' };
export const SITE_B: SiteScope = { siteId: 'site-b', organizationId: 'org-b', branchId: null };
export const at = (day: number, hhmm: string): string => { const [h, m] = hhmm.split(':').map(Number); return new Date(Date.UTC(2026, 11, 21 + day, h, m)).toISOString(); };

const dayWindows = (from: Date, to: Date): Window[] => {
  const out: Window[] = []; const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() - 1));
  while (d.getTime() <= to.getTime() + 86_400_000) { out.push({ start: new Date(d.getTime() + 9 * 3600_000).toISOString(), end: new Date(d.getTime() + 17 * 3600_000).toISOString() }); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
};
const text = (en: string, ar?: string) => ({ en, ...(ar ? { ar } : {}) });

export interface PracticeFacts { orgRef: string; branchIds: string[]; clinicians: DClinician[]; chairs: DChair[]; equipment: DEquipment[]; closedBranches: Set<string>; facility: FacilityFacts; feedback: FeedbackRow[] }
export const service = (o: Partial<DentalService> & { serviceRef: string }): DentalService => ({
  kind: 'CONSULTATION', label: text('Consultation'), durationMinutes: 30, priceMinor: 40000, currency: 'EGP', depositMinor: 0, preparation: null, specialty: null, chairCapabilities: [], equipmentKinds: [], branchIds: ['b1', 'b2'],
  publicListed: true, bookableOnline: true, acceptMode: 'INSTANT', paused: false, cancellationCutoffHours: 24, cancellationText: text('Free until 24 hours before; the deposit is kept after that.'), insurers: [], ...o,
});
function practice(orgRef: string, branchIds: string[], tag: string): PracticeFacts {
  const clin = (id: string, branches: string[], specialties: string[]): DClinician => ({ id, branchIds: branches, specialties, working: [], absences: [] });
  const clinicians = [clin(`${tag}-d1`, branchIds, ['GENERAL', 'ORTHO']), clin(`${tag}-d2`, branchIds.slice(0, 1), ['GENERAL'])];
  const chairs: DChair[] = branchIds.flatMap((b) => [{ id: `${tag}-${b}-c1`, branchId: b, capabilities: ['XRAY'], downtime: [] }, { id: `${tag}-${b}-c2`, branchId: b, capabilities: [], downtime: [] }]);
  const equipment: DEquipment[] = branchIds.map((b) => ({ id: `${tag}-${b}-scanner`, branchId: b, kind: 'INTRAORAL_SCANNER', downtime: [] }));
  const services = [
    service({ serviceRef: 'svc-consult', branchIds }),
    service({ serviceRef: 'svc-followup', kind: 'FOLLOW_UP', label: text('Follow-up'), durationMinutes: 20, priceMinor: 15000, branchIds }),
    service({ serviceRef: 'svc-scan', label: text('Consultation with scan'), durationMinutes: 45, priceMinor: 60000, depositMinor: 10000, equipmentKinds: ['INTRAORAL_SCANNER'], chairCapabilities: ['XRAY'], branchIds }),
    service({ serviceRef: 'svc-review', label: text('Reviewed consultation'), priceMinor: 50000, acceptMode: 'REQUEST', branchIds }),
    service({ serviceRef: 'svc-urgent', kind: 'URGENT_REQUEST', label: text('Urgent appointment request'), durationMinutes: null, priceMinor: 25000, bookableOnline: false, branchIds }),
    service({ serviceRef: 'svc-implant', kind: 'TREATMENT_SESSION', label: text('Implant session'), durationMinutes: 90, priceMinor: 900000, bookableOnline: false, branchIds }),
    service({ serviceRef: 'svc-hidden', label: text('Hidden service'), publicListed: false, branchIds }),
  ];
  return {
    orgRef, branchIds, clinicians, chairs, equipment, closedBranches: new Set(), feedback: [],
    facility: {
      branches: branchIds.map((b) => ({ branchId: b, name: text(`Branch ${b}`), address: text('Synthetic street 1'), phone: null })),
      team: [
        { practitionerRef: `${tag}-d1`, name: text('Dr Sample One'), role: 'DENTIST', specialties: ['GENERAL', 'ORTHO'], languages: ['ar', 'en'], branchIds, credentialVerified: true, listedPublicly: true, photoAssetId: `${tag}-team-1` },
        { practitionerRef: `${tag}-d2`, name: text('Dr Sample Two'), role: 'DENTIST', specialties: ['GENERAL'], languages: ['ar'], branchIds: branchIds.slice(0, 1), credentialVerified: false, listedPublicly: true, photoAssetId: null },
        { practitionerRef: `${tag}-d3`, name: text('Dr Sample Three'), role: 'DENTIST', specialties: ['PERIO'], languages: ['en'], branchIds, credentialVerified: true, listedPublicly: false, photoAssetId: null },
      ],
      services, paymentOptions: [{ code: 'CASH', label: text('Cash'), note: null }, { code: 'INSTALMENTS', label: text('Instalments'), note: text('Agreed per treatment plan') }],
      planPolicy: { plansAfterExamination: true, depositPolicy: text('A deposit may be requested when you accept a plan'), instalmentsAvailable: true, revisionPolicy: text('A revised plan keeps your deposit') }, facilityAssetIds: [`${tag}-room-1`, `${tag}-room-2`],
    },
  };
}

interface PatientData { patientRef: string; plans: PlanVersion[]; payments: PaymentRow[]; sessions: PatientSession[]; consents: PatientConsentRow[]; images: PatientImageRow[]; grants: Map<string, { scopes: DelegateScope[]; expiresAt: string | null }> }

/** A practice system with ONE calendar shared by every channel: the site, the reception desk, other branches. A conflict seen by one is a conflict for all. */
export class FixtureDentalBackend implements DentalBackend {
  readonly practices = new Map<string, PracticeFacts>();
  private readonly bySite = new Map<string, { org: string; branches: string[] }>();
  readonly bookings = new Map<string, { booking: DBooking; org: string; state: AppointmentSnap['state']; serviceRef: string; holdExpiresAt: string | null; depositPaidMinor: number; owner: string }>();
  private readonly keys = new Map<string, string>();
  private readonly refundKeys = new Set<string>();
  readonly urgent: Array<{ triageRef: string; org: string; branchId: string; contact: { name: string; phone: string } }> = [];
  readonly patients = new Map<string, PatientData>(); // by `${org}|${sub}`
  readonly refunds: Array<{ appointmentRef: string; amountMinor: number }> = [];
  down = false; seq = 0;
  constructor(public now: () => Date) {
    this.practices.set('org-a', practice('org-a', ['b1', 'b2'], 'a'));
    this.practices.set('org-b', practice('org-b', ['b9'], 'b'));
    this.bySite.set(SITE_A.siteId, { org: 'org-a', branches: ['b1', 'b2'] }); this.bySite.set(SITE_A_B2.siteId, { org: 'org-a', branches: ['b2'] }); this.bySite.set(SITE_B.siteId, { org: 'org-b', branches: ['b9'] });
  }
  P(org: string): PracticeFacts { return this.practices.get(org)!; }
  private id(p: string): string { return `${p}-${++this.seq}`; }
  private live(org: string): DBooking[] {
    const n = this.now().getTime();
    return [...this.bookings.values()].filter((x) => x.org === org && (x.state === 'CONFIRMED' || (x.state === 'HELD' && (!x.holdExpiresAt || Date.parse(x.holdExpiresAt) > n)))).map((x) => x.booking);
  }
  async scope(site: SiteScope): Promise<DentalTarget | null> { if (this.down) throw new DentalBackendError('UNAVAILABLE', 'down'); const s = this.bySite.get(site.siteId); return s && s.org === site.organizationId ? { orgRef: s.org, branchIds: [...s.branches] } : null; }
  async facility(t: DentalTarget) { return structuredClone(this.P(t.orgRef).facility); }
  private world(org: string, branchId: string, from: Date, to: Date): DentalResources {
    const p = this.P(org);
    const open = p.closedBranches.has(branchId) ? [] : dayWindows(from, to);
    return { branchId, branchOpen: open, clinicians: p.clinicians.map((c) => ({ ...c, working: dayWindows(from, to) })), chairs: p.chairs, equipment: p.equipment, bookings: this.live(org), turnoverMinutes: 10 };
  }
  async resources(t: DentalTarget, branchId: string, from: Date, to: Date) { if (!t.branchIds.includes(branchId)) throw new DentalBackendError('NOT_FOUND', 'branch'); return this.world(t.orgRef, branchId, from, to); }
  /** Reception books directly (same rules, same calendar). `chairId` can be forced to create a real clash. */
  deskBook(org: string, i: { branchId: string; clinicianId: string; chairId?: string; start: string; durationMinutes: number; equipmentKinds?: string[]; serviceRef?: string }): string {
    const w = this.world(org, i.branchId, new Date(Date.parse(i.start) - 86_400_000), new Date(Date.parse(i.start) + 86_400_000));
    const d = checkSchedule(w, { start: i.start, need: { durationMinutes: i.durationMinutes, specialty: null, chairCapabilities: [], equipmentKinds: i.equipmentKinds ?? [] }, now: new Date(0), leadMinutes: 0, pinClinicianId: i.clinicianId, pinChairId: i.chairId ?? null });
    if (!d.ok) throw new DentalBackendError('SLOT_TAKEN', 'desk conflict', { conflicts: d.conflicts });
    const ref = this.id('appt'); this.bookings.set(ref, { booking: { appointmentRef: ref, branchId: i.branchId, clinicianId: d.assignment.clinicianId, chairId: d.assignment.chairId, equipmentIds: d.assignment.equipmentIds, start: d.start, end: d.end }, org, state: 'CONFIRMED', serviceRef: i.serviceRef ?? 'desk', holdExpiresAt: null, depositPaidMinor: 0, owner: 'desk' });
    return ref;
  }
  private snap(ref: string): AppointmentSnap { const x = this.bookings.get(ref)!; return { appointmentRef: ref, branchId: x.booking.branchId, serviceRef: x.serviceRef, clinicianId: x.booking.clinicianId, chairId: x.booking.chairId, equipmentIds: x.booking.equipmentIds, start: x.booking.start, end: x.booking.end, state: x.state, holdExpiresAt: x.holdExpiresAt, depositPaidMinor: x.depositPaidMinor }; }
  async hold(t: DentalTarget, i: Parameters<DentalBackend['hold']>[1]) {
    const k = `${t.orgRef}|${i.requestKey}`; const prior = this.keys.get(k); if (prior) return this.snap(prior);
    if (!t.branchIds.includes(i.branchId)) throw new DentalBackendError('NOT_FOUND', 'branch');
    const svc = this.P(t.orgRef).facility.services.find((s) => s.serviceRef === i.serviceRef)!;
    const w = this.world(t.orgRef, i.branchId, new Date(Date.parse(i.start) - 86_400_000), new Date(Date.parse(i.end) + 86_400_000));
    // Authoritative re-check against the CURRENT shared calendar. The chair may differ from the quote's pick when another chair is still free.
    const d = checkSchedule(w, { start: i.start, need: { durationMinutes: svc.durationMinutes!, specialty: svc.specialty, chairCapabilities: svc.chairCapabilities, equipmentKinds: svc.equipmentKinds }, now: new Date(0), leadMinutes: 0, pinClinicianId: i.clinicianId });
    if (!d.ok) throw new DentalBackendError('SLOT_TAKEN', 'slot taken', { conflicts: d.conflicts });
    const ref = this.id('appt'); const exp = new Date(this.now().getTime() + i.holdMinutes * 60_000).toISOString();
    this.bookings.set(ref, { booking: { appointmentRef: ref, branchId: i.branchId, clinicianId: d.assignment.clinicianId, chairId: d.assignment.chairId, equipmentIds: d.assignment.equipmentIds, start: d.start, end: d.end }, org: t.orgRef, state: 'HELD', serviceRef: i.serviceRef, holdExpiresAt: exp, depositPaidMinor: 0, owner: i.ownerRef });
    this.keys.set(k, ref); return this.snap(ref);
  }
  private own(t: DentalTarget, ref: string) { const x = this.bookings.get(ref); if (!x || x.org !== t.orgRef) throw new DentalBackendError('NOT_FOUND', 'appointment'); return x; }
  async confirm(t: DentalTarget, ref: string) { const x = this.own(t, ref); if (x.state === 'CANCELLED') throw new DentalBackendError('REFUSED', 'cancelled'); x.state = 'CONFIRMED'; x.holdExpiresAt = null; return this.snap(ref); }
  async cancel(t: DentalTarget, ref: string) { const x = this.own(t, ref); if (x.state !== 'CANCELLED') x.state = 'CANCELLED'; return this.snap(ref); }
  async appointment(t: DentalTarget, ref: string) { const x = this.bookings.get(ref); return x && x.org === t.orgRef ? this.snap(ref) : null; }
  async submitUrgent(t: DentalTarget, i: Parameters<DentalBackend['submitUrgent']>[1]) {
    const k = `${t.orgRef}|urgent|${i.requestKey}`; const prior = this.keys.get(k); if (prior) return { triageRef: prior };
    const triageRef = this.id('triage'); this.urgent.push({ triageRef, org: t.orgRef, branchId: i.branchId, contact: i.contact }); this.keys.set(k, triageRef); return { triageRef };
  }
  async depositCheckout(t: DentalTarget, i: { appointmentRef: string; amountMinor: number }) { this.own(t, i.appointmentRef); return { reference: `dep-${i.appointmentRef}`, expiresAt: new Date(this.now().getTime() + 900_000).toISOString(), provider: 'test-sink' }; }
  /** The payment provider's capture, applied to the practice's books. */
  captureDeposit(ref: string, amountMinor: number): void { const x = this.bookings.get(ref)!; x.depositPaidMinor += amountMinor; }
  async refundDeposit(t: DentalTarget, ref: string, amountMinor: number, reason: string) {
    const x = this.own(t, ref); const key = `${ref}|${reason}`; if (this.refundKeys.has(key)) return 'REFUNDED' as const;
    if (x.depositPaidMinor < amountMinor) return 'NOTHING_TO_REFUND' as const;
    this.refundKeys.add(key); x.depositPaidMinor -= amountMinor; this.refunds.push({ appointmentRef: ref, amountMinor }); return 'REFUNDED' as const;
  }
  async feedback(t: DentalTarget) { return structuredClone(this.P(t.orgRef).feedback); }
  async followUpEligible(t: DentalTarget, patientRef: string) { return [...this.patients.entries()].some(([k, d]) => k.startsWith(`${t.orgRef}|`) && d.patientRef === patientRef && d.sessions.some((s) => s.state === 'DONE')); }

  // private data
  addPatient(org: string, sub: string, p: Partial<PatientData> = {}): PatientData {
    const d: PatientData = { patientRef: `pt-${org}-${sub}`, plans: [], payments: [], sessions: [], consents: [], images: [], grants: new Map(), ...p }; this.patients.set(`${org}|${sub}`, d); return d;
  }
  private pd(t: DentalTarget, patientRef: string): PatientData | null { for (const [k, v] of this.patients) if (k.startsWith(`${t.orgRef}|`) && v.patientRef === patientRef) return v; return null; }
  async patientRef(t: DentalTarget, sub: string) { return this.patients.get(`${t.orgRef}|${sub}`)?.patientRef ?? null; }
  async plans(t: DentalTarget, r: string) { return structuredClone(this.pd(t, r)?.plans ?? []); }
  async payments(t: DentalTarget, r: string) { return structuredClone(this.pd(t, r)?.payments ?? []); }
  async sessions(t: DentalTarget, r: string) { return structuredClone(this.pd(t, r)?.sessions ?? []); }
  async consents(t: DentalTarget, r: string) { return structuredClone(this.pd(t, r)?.consents ?? []); }
  async images(t: DentalTarget, r: string) { return structuredClone(this.pd(t, r)?.images ?? []); }
  async appointments(t: DentalTarget, r: string) { const owner = [...this.patients.entries()].find(([k, v]) => k.startsWith(`${t.orgRef}|`) && v.patientRef === r)?.[0].split('|')[1]; return [...this.bookings.keys()].filter((ref) => this.bookings.get(ref)!.org === t.orgRef && this.bookings.get(ref)!.owner === `p:${owner}`).map((ref) => this.snap(ref)); }
  async delegateScopes(t: DentalTarget, r: string, sub: string) { return this.pd(t, r)?.grants.get(sub) ?? null; }
  async decidePlan(t: DentalTarget, i: { patientRef: string; planId: string; version: number; decision: 'ACCEPT' | 'DECLINE' }) {
    const d = this.pd(t, i.patientRef)!; const v = d.plans.find((x) => x.planId === i.planId && x.version === i.version)!;
    if (v.state !== 'PROPOSED') throw new DentalBackendError('REFUSED', 'only a proposal can be decided');
    if (i.decision === 'ACCEPT') { for (const o of d.plans) if (o.planId === i.planId && o.state === 'ACCEPTED') o.state = 'SUPERSEDED'; v.state = 'ACCEPTED'; } else v.state = 'DECLINED';
    v.decidedAt = this.now().toISOString(); return structuredClone(v);
  }
  private payKeys = new Map<string, string>();
  async startPayment(t: DentalTarget, i: { patientRef: string; planId: string; amountMinor: number; payerSub: string; key: string }) {
    const d = this.pd(t, i.patientRef)!; const k = `${i.patientRef}|${i.key}`; const prior = this.payKeys.get(k);
    if (prior) { const p = d.payments.find((x) => x.paymentId === prior)!; return { paymentId: p.paymentId, status: p.status, payUrl: null }; }
    const ver = Math.max(...d.plans.filter((x) => x.planId === i.planId).map((x) => x.version));
    const hasAccepted = d.plans.some((x) => x.planId === i.planId && x.state === 'ACCEPTED');
    const p: PaymentRow = { paymentId: this.id('pay'), planId: i.planId, kind: hasAccepted ? 'INSTALMENT' : 'DEPOSIT', amountMinor: i.amountMinor, status: 'PENDING', payerSub: i.payerSub, atPlanVersion: ver, instalmentNo: hasAccepted ? d.payments.filter((x) => x.kind === 'INSTALMENT').length + 1 : null, dueOn: null, refunds: [], capturedAt: null };
    d.payments.push(p); this.payKeys.set(k, p.paymentId); return { paymentId: p.paymentId, status: p.status, payUrl: `https://pay.test.kiorly.example/${p.paymentId}` };
  }
  /** Practice-side actions used by tests. */
  capturePayment(org: string, sub: string, paymentId: string): void { const p = this.patients.get(`${org}|${sub}`)!.payments.find((x) => x.paymentId === paymentId)!; p.status = 'CAPTURED'; p.capturedAt = this.now().toISOString(); }
  refundPayment(org: string, sub: string, paymentId: string, amountMinor: number): void {
    const p = this.patients.get(`${org}|${sub}`)!.payments.find((x) => x.paymentId === paymentId)!;
    if (amountMinor > p.amountMinor - refundedOf(p)) throw new DentalBackendError('REFUSED', 'refund exceeds payment');
    p.refunds.push({ refundId: this.id('rf'), amountMinor, at: this.now().toISOString(), reason: 'PARTIAL' });
  }
  revisePlan(org: string, sub: string, planId: string, items: PlanVersion['items'], depositRequiredMinor = 0): PlanVersion {
    const d = this.patients.get(`${org}|${sub}`)!; const vs = d.plans.filter((x) => x.planId === planId); const next = Math.max(...vs.map((x) => x.version)) + 1;
    for (const v of vs) if (v.state === 'PROPOSED') v.state = 'SUPERSEDED';
    const nv: PlanVersion = { planId, version: next, state: 'PROPOSED', items, totalMinor: items.reduce((a, b) => a + b.priceMinor, 0), currency: 'EGP', proposedAt: this.now().toISOString(), decidedAt: null, depositRequiredMinor }; d.plans.push(nv); return nv;
  }
}

export class FakePurger implements MediaPurgePort {
  confirm = true; calls: Array<{ tags: string[]; derivativeIds: string[] }> = [];
  async purge(tags: readonly string[], derivativeIds: readonly string[]) { this.calls.push({ tags: [...tags], derivativeIds: [...derivativeIds] }); return { confirmed: this.confirm }; }
}
class DentalMemoryBookingSite implements BookingSiteStore {
  private slots = new Map<string, { bookingId: string; channel: string }>(); private byBooking = new Map<string, string>(); private attrs = new Map<string, Attribution>();
  async claimSlot(k: string, bookingId: string, channel: string) { const c = this.slots.get(k); if (c) return { ok: c.bookingId === bookingId, replay: c.bookingId === bookingId, winnerBookingId: c.bookingId }; this.slots.set(k, { bookingId, channel }); this.byBooking.set(bookingId, k); return { ok: true, replay: false, winnerBookingId: bookingId }; }
  async releaseSlot(bookingId: string) { const k = this.byBooking.get(bookingId); if (k) { this.slots.delete(k); this.byBooking.delete(bookingId); } }
  async saveAttribution(bookingId: string, a: Attribution) { const c = this.attrs.get(bookingId); if (c) return { stored: c, created: false }; this.attrs.set(bookingId, a); return { stored: a, created: true }; }
  async getAttribution(id: string) { return this.attrs.get(id) ?? null; }
  async saveHandoff() { /* not needed here */ } async getHandoff() { return null; } async consumeHandoff() { return false; }
  claimedKeys() { return [...this.slots.keys()]; }
}

export const guest = (id = 'sess-1'): CallContext['actor'] => ({ kind: 'GUEST', subjectId: id });
export const passport = (sub = 'u-1'): CallContext['actor'] => ({ kind: 'PASSPORT', subjectId: sub });

export function build(o: { serving?: boolean } = {}) {
  let n = 0; const clock = { now: T0 };
  const backend = new FixtureDentalBackend(() => clock.now); const store = new MemoryDentalStore(); const purger = new FakePurger(); const bs = new DentalMemoryBookingSite();
  const facts = { v: o.serving === false ? { siteServes: false, canonicalHost: null, hostOrigin: 'INCLUDED' as const } : { siteServes: true, canonicalHost: 'nile-smile.test.kiorly.example', hostOrigin: 'INCLUDED' as const } };
  const unapproved = new Set<string>();
  const practitioners = { approved: async (_s: unknown, refs: readonly string[]) => new Set(refs.filter((r) => !unapproved.has(r))) };
  const deps: DentalSiteDeps = { backend, practitioners, store, purger, siteFacts: async () => facts.v, directAgreement: async () => ({ version: 'DIRECT_ZERO_V1', contracted: false, percentBps: 0 }), now: () => clock.now, newId: (p) => `${p}_${++n}`, leadMinutes: 30 };
  const siteBooking = new ProviderSiteBookingService(bs, 'https://app.test.kiorly.example', () => clock.now);
  const svc = new DentalSiteService(deps, siteBooking); const adapter = new DentalSiteAdapter(svc);
  const gateway = new AdapterGateway(undefined, () => `corr_${++n}`); gateway.register(adapter);
  const media = new DentalMediaService(store, purger, () => clock.now, (p) => `${p}_${++n}`); const mediaPort = new DentalMediaConsentPort(store, () => clock.now);
  const priv = new DentalPrivateService(backend, () => clock.now);
  const call = <T>(scope: SiteScope, op: Parameters<AdapterGateway['call']>[1], actor: CallContext['actor'], input: unknown, idem?: string, corr?: string) =>
    gateway.call<T>({ siteId: scope.siteId, organizationId: scope.organizationId, branchId: scope.branchId, product: 'DENTAL', source: 'DIRECT' }, op, { locale: 'en', actor, ...(idem ? { idempotencyKey: idem } : {}), ...(corr ? { correlationId: corr } : {}) }, input);
  return { backend, unapproved, store, purger, bs, svc, adapter, gateway, media, mediaPort, priv, deps, siteBooking, facts, call, setNow: (d: Date) => { clock.now = d; }, clock };
}
