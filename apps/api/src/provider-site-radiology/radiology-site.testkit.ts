import { AdapterGateway } from '../provider-sites/provider-sites-public';
import {
  TURNOVER_MINUTES, type Booking, type CentreProfile, type DeviceClass, type Downtime, type Equipment, type ExamType, type Reservation, type Room, type RoutedCheck, type StaffMember, type StaffRole, type StudyFacts,
} from './radiology-site-core';
import { CentreUnavailableError, type CentreCapability, type CentreScope, type RadiologyCentrePort, type ReleasedReport, type VaultPort, type ScannerPort, type PaymentReferencePort, type RadiologySiteStore } from './radiology-site.ports';
import { MemoryRadiologySiteStore } from './memory-store';
import { RadiologySiteService, type HandoffPort } from './radiology-site.service';
import { RadiologyAdapter } from './radiology-site.adapter';

/** Synthetic fixtures only. Fictional centres, fictional people; nothing here is a real facility, patient or study. */
export const NOW = new Date('2026-12-21T07:00:00Z');
export const DAY = '2026-12-22'; // a Tuesday inside opening hours
export const ipsum = (b: number): string => `https://viewer.test.kiorly.example/s/${'x'.repeat(b)}`;
export const PDF = Buffer.from('%PDF-1.4\n% synthetic referral\n').toString('base64');
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('synthetic')]).toString('base64');

const t = (en: string, ar?: string) => ({ en, ...(ar ? { ar } : {}) });
export const EXAMS: ExamType[] = [
  { examRef: 'ex-chest-xr', modality: 'XR', code: 'XR-CHEST', name: t('Chest X-ray', 'أشعة على الصدر'), bodyPart: 'CHEST', active: true, branchIds: ['B1'], priceBasis: 'FIXED', priceMinor: 45000, currency: 'EGP', durationMinutes: 15, contrast: false,
    preparation: { text: t('Remove metal objects.'), approvedBy: 'rl1', approvedAt: '2026-12-01T00:00:00Z', version: 2 }, insurance: { accepted: ['ins-alpha'], preApprovalRequired: false }, referralRequired: true },
  { examRef: 'ex-ct-abd', modality: 'CT', code: 'CT-ABD-C', name: t('CT abdomen with contrast'), bodyPart: 'ABDOMEN', active: true, branchIds: ['B1'], priceBasis: 'FROM', priceMinor: 250000, currency: 'EGP', durationMinutes: 30, contrast: true,
    preparation: { text: t('DRAFT unapproved text'), approvedBy: null, approvedAt: null, version: 1 }, insurance: { accepted: ['ins-alpha'], preApprovalRequired: true }, referralRequired: true },
  { examRef: 'ex-mr-knee', modality: 'MR', code: 'MR-KNEE', name: t('MRI knee'), bodyPart: 'KNEE', active: true, branchIds: ['B1'], priceBasis: 'QUOTE_ON_REVIEW', priceMinor: null, currency: 'EGP', durationMinutes: 45, contrast: false,
    preparation: null, insurance: { accepted: ['ins-alpha'], preApprovalRequired: true }, referralRequired: true },
  { examRef: 'ex-us-abd', modality: 'US', code: 'US-ABD', name: t('Ultrasound abdomen'), bodyPart: 'ABDOMEN', active: true, branchIds: ['B1'], priceBasis: 'INSURANCE_ONLY', priceMinor: null, currency: 'EGP', durationMinutes: 20, contrast: false,
    preparation: { text: t('Fast for 6 hours.'), approvedBy: 'rl1', approvedAt: '2026-12-01T00:00:00Z', version: 1 }, insurance: { accepted: ['ins-alpha'], preApprovalRequired: false }, referralRequired: true },
];
const eq = (equipmentId: string, modality: Equipment['modality'], roomId: string, branchId = 'B1'): Equipment => ({ equipmentId, branchId, modality, label: t(`${modality} unit`), roomId, status: 'IN_SERVICE' });
const person = (staffId: string, roles: StaffRole[], org = 'orgIND', branchIds = ['B1']): StaffMember => ({ staffId, branchIds, roles, active: true, organizationId: org });

export interface Tenant { profile: CentreProfile; exams: ExamType[]; equipment: Equipment[]; rooms: Room[]; downtime: Downtime[]; roster: StaffMember[]; bookings: Map<string, { reservation: Reservation; expiresAt: string | null; confirmed: boolean }>; workItems: Map<string, { checks: readonly RoutedCheck[]; accession: string }>; studies: Map<string, StudyFacts>; reports: Map<string, ReleasedReport>; viewerOn: boolean; viewerUrl: string }

const brand = (n: string) => ({ displayName: t(n), logoRef: `logo-${n}`, themeRef: null });
export function independentTenant(): Tenant {
  return {
    profile: { facilityId: 'fac-ind', organizationId: 'orgIND', mode: 'INDEPENDENT_CENTRE', parentOrganizationId: null, departmentId: null, branding: brand('Nile Imaging Centre'), parentBranding: null, staffPoolRef: 'pool-ind', parentStaffPoolRef: null, permissionSetRef: 'perm-ind', parentPermissionSetRef: null, ledgerRef: 'led-ind', parentLedgerRef: null, payeeRef: 'payee-ind', parentPayeeRef: null, costCentre: null, currency: 'EGP' },
    exams: EXAMS.map((e) => ({ ...e })), equipment: [eq('XR-1', 'XR', 'R-XR'), eq('CT-1', 'CT', 'R-CT1'), eq('CT-2', 'CT', 'R-CT2'), eq('MR-1', 'MR', 'R-MR'), eq('US-1', 'US', 'R-US')],
    rooms: ['R-XR', 'R-CT1', 'R-CT2', 'R-MR', 'R-US'].map((roomId) => ({ roomId, branchId: 'B1', supports: [roomId === 'R-XR' ? 'XR' : roomId.startsWith('R-CT') ? 'CT' : roomId === 'R-MR' ? 'MR' : 'US'] as Room['supports'][number][] })),
    downtime: [], roster: [person('i1', ['INTAKE']), person('ins1', ['INSURANCE_OFFICER']), person('rg1', ['RADIOGRAPHER']), person('rg2', ['RADIOGRAPHER']), person('rl1', ['RADIOLOGIST']), person('ms1', ['MR_SAFETY_OFFICER'])],
    bookings: new Map(), workItems: new Map(), studies: new Map(), reports: new Map(), viewerOn: true, viewerUrl: 'https://viewer.test.kiorly.example/o/opaque-ref',
  };
}
/** An internal department of a hospital: its own staff and permissions, the hospital's ledger and (without its own brand) the hospital's name. */
export function departmentTenant(opts: { ownBrand?: boolean } = {}): Tenant {
  const base = independentTenant();
  return {
    ...base,
    profile: { facilityId: 'fac-dept', organizationId: 'orgDEPT', mode: 'INTERNAL_DEPARTMENT', parentOrganizationId: 'orgHOSP', departmentId: 'dept-rad', branding: opts.ownBrand ? brand('Cedar Radiology Dept') : { displayName: {}, logoRef: null, themeRef: null }, parentBranding: brand('Cedar General Hospital'), staffPoolRef: 'pool-dept', parentStaffPoolRef: 'pool-hosp', permissionSetRef: 'perm-dept', parentPermissionSetRef: 'perm-hosp', ledgerRef: 'led-dept-unused', parentLedgerRef: 'led-hosp', payeeRef: 'payee-dept-unused', parentPayeeRef: 'payee-hosp', costCentre: 'CC-RAD', currency: 'EGP' },
    roster: base.roster.map((s) => ({ ...s, organizationId: 'orgDEPT', staffId: `d-${s.staffId}` })),
  };
}

/** In-memory RIS/PACS: atomic holds, downtime, studies, reports. */
export class FixtureCentre implements RadiologyCentrePort {
  unreachable = false; calls: string[] = []; caps = new Set<CentreCapability>(['EXAM_CATALOG', 'EQUIPMENT', 'ROSTER', 'RESERVATIONS', 'WORK_ITEMS', 'STUDIES', 'REPORTS', 'VIEWER']);
  constructor(readonly tenants: Map<string, Tenant>, private readonly clock: () => Date = () => NOW) {}
  private tn(scope: CentreScope): Tenant {
    if (this.unreachable) throw new CentreUnavailableError('CENTRE_UNREACHABLE');
    const x = this.tenants.get(scope.facilityId);
    if (!x || x.profile.organizationId !== scope.organizationId) throw new CentreUnavailableError('CENTRE_CAPABILITY_UNSUPPORTED', 'EXAM_CATALOG');
    return x;
  }
  capabilities() { return this.caps as ReadonlySet<CentreCapability>; }
  async profile(s: CentreScope) { return this.tn(s).profile; }
  async exams(s: CentreScope) { return this.tn(s).exams; }
  async equipment(s: CentreScope) { const x = this.tn(s); return { equipment: x.equipment, rooms: x.rooms, downtime: x.downtime, openingHours: { startHour: 8, endHour: 18 } }; }
  async roster(s: CentreScope) { return this.tn(s).roster; }
  async bookings(s: CentreScope): Promise<Booking[]> { return this.liveBookings(s); }
  /** Synchronous on purpose: check-and-set in `hold` must be atomic, like a unique constraint at the centre. */
  private liveBookings(s: CentreScope): Booking[] {
    const now = this.clock().getTime();
    return [...this.tn(s).bookings.entries()].filter(([, b]) => b.confirmed || !b.expiresAt || Date.parse(b.expiresAt) > now).map(([id, b]) => ({ bookingId: id, equipmentId: b.reservation.equipmentId, roomId: b.reservation.roomId, staffIds: b.reservation.staff.map((x) => x.staffId), startsAt: b.reservation.startsAt, endsAt: b.reservation.endsAt }));
  }
  async hold(s: CentreScope, r: { requestId: string; reservation: Reservation; expiresAt: string }) {
    const x = this.tn(s); this.calls.push(`hold:${r.requestId}`);
    if (x.bookings.has(r.requestId)) return { held: true as const };
    const a = r.reservation; const gap = TURNOVER_MINUTES * 60_000;
    for (const b of this.liveBookings(s)) {
      const clash = Date.parse(a.startsAt) - gap < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt) + gap;
      if (clash && (b.equipmentId === a.equipmentId || b.roomId === a.roomId)) return { held: false as const, reason: 'SLOT_TAKEN' as const };
      if (Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt) && a.staff.some((p) => b.staffIds.includes(p.staffId))) return { held: false as const, reason: 'RESOURCE_UNAVAILABLE' as const };
    }
    const m = x.equipment.find((e) => e.equipmentId === a.equipmentId);
    if (!m || m.status !== 'IN_SERVICE') return { held: false as const, reason: 'RESOURCE_UNAVAILABLE' as const };
    x.bookings.set(r.requestId, { reservation: a, expiresAt: r.expiresAt, confirmed: false }); return { held: true as const };
  }
  async confirmHold(s: CentreScope, requestId: string) { const b = this.tn(s).bookings.get(requestId); if (!b || (b.expiresAt && Date.parse(b.expiresAt) <= this.clock().getTime() && !b.confirmed)) return { confirmed: false }; b.confirmed = true; b.expiresAt = null; this.calls.push(`confirm:${requestId}`); return { confirmed: true }; }
  async release(s: CentreScope, requestId: string) { this.tn(s).bookings.delete(requestId); this.calls.push(`release:${requestId}`); }
  async move(s: CentreScope, requestId: string, to: Reservation) { const x = this.tn(s); const b = x.bookings.get(requestId); if (!b) return { moved: false }; x.bookings.delete(requestId); const h = await this.hold(s, { requestId, reservation: to, expiresAt: b.expiresAt ?? '2099-01-01T00:00:00Z' }); if (!h.held) { x.bookings.set(requestId, b); return { moved: false }; } x.bookings.get(requestId)!.confirmed = b.confirmed; x.bookings.get(requestId)!.expiresAt = b.expiresAt; return { moved: true }; }
  async submitWorkItem(s: CentreScope, w: { requestId: string; checks: readonly RoutedCheck[] }) { const x = this.tn(s); const accession = `ACC-${w.requestId.slice(-6)}`; x.workItems.set(w.requestId, { checks: w.checks, accession }); return { centreRef: `RIS-${w.requestId.slice(-6)}`, accession }; }
  async study(s: CentreScope, accession: string) { return this.tn(s).studies.get(accession) ?? null; }
  async report(s: CentreScope, accession: string) { return this.tn(s).reports.get(accession) ?? null; }
  async viewer(s: CentreScope, _v: { accession: string; subjectKey: string; device: DeviceClass }) { const x = this.tn(s); return x.viewerOn ? { url: x.viewerUrl, expiresAt: new Date(this.clock().getTime() + 600_000).toISOString() } : null; }
}

export class CollectingVault implements VaultPort { stored: string[] = []; async put(r: { documentId: string }) { this.stored.push(r.documentId); return { storageRef: `vault://${r.documentId}` }; } }
export class FixedScanner implements ScannerPort { constructor(public verdict: 'CLEAN' | 'REJECTED' | 'PENDING' = 'CLEAN') {} async scan() { return this.verdict; } }
export class RecordingPayments implements PaymentReferencePort { calls: Array<{ requestId: string; amountMinor: number; payee: string }> = []; async reference(r: { requestId: string; amountMinor: number; currency: string; financial: { payeeRef: string } }) { this.calls.push({ requestId: r.requestId, amountMinor: r.amountMinor, payee: r.financial.payeeRef }); return { reference: `ref-${r.requestId}`, expiresAt: '2026-12-21T08:00:00Z', provider: 'MOCK' }; } }

export interface World {
  svc: RadiologySiteService; gateway: AdapterGateway; store: RadiologySiteStore; centre: FixtureCentre; vault: CollectingVault; scanner: FixedScanner; payments: RecordingPayments; flags: { on: Set<string> }; clock: { now: Date };
  ctx: (o?: Partial<{ siteId: string; org: string; branch: string | null; kind: 'GUEST' | 'PASSPORT' | 'DELEGATE'; subject: string; key: string }>) => { scope: { siteId: string; organizationId: string; branchId: string | null; product: 'RADIOLOGY'; source: 'DIRECT' }; c: { locale: string; actor: { kind: 'GUEST' | 'PASSPORT' | 'DELEGATE'; subjectId?: string }; idempotencyKey?: string; correlationId?: string } };
  call: <T>(op: Parameters<AdapterGateway['call']>[1], input: unknown, o?: Parameters<World['ctx']>[0]) => Promise<T>;
  staff: (sub: string, org?: string, branches?: string[]) => { sub: string; organizationId: string; branchIds: string[] };
}
export async function buildWorld(o: { tenants?: Tenant[]; flagOn?: boolean; store?: RadiologySiteStore } = {}): Promise<World> {
  const tenants = new Map<string, Tenant>(); for (const x of o.tenants ?? [independentTenant(), departmentTenant()]) tenants.set(x.profile.facilityId, x);
  const clock = { now: NOW }; const centre = new FixtureCentre(tenants, () => clock.now); const store = o.store ?? new MemoryRadiologySiteStore();
  const vault = new CollectingVault(); const scanner = new FixedScanner(); const payments = new RecordingPayments(); const flags = { on: new Set<string>(o.flagOn === false ? [] : ['radiology.passport_portal_v1']) };
  const handoff: HandoffPort = { issuePortal: async (i) => ({ ok: true, url: `https://app.test.kiorly.example/h/ho_${i.siteId}`, expiresAt: new Date(clock.now.getTime() + 300_000).toISOString() }) };
  const svc = new RadiologySiteService({ store, centre, payments, flags: { isOn: async (k) => flags.on.has(k) }, scanner, vault, handoff, viewerOrigins: ['https://viewer.test.kiorly.example'], now: () => clock.now, newId: (() => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; })() });
  await svc.linkCentre({ siteId: 'siteIND', organizationId: 'orgIND', branchId: 'B1', facilityId: 'fac-ind', mode: 'INDEPENDENT_CENTRE', linkedBy: 'ops', active: true });
  await svc.linkCentre({ siteId: 'siteDEPT', organizationId: 'orgDEPT', branchId: 'B1', facilityId: 'fac-dept', mode: 'INTERNAL_DEPARTMENT', linkedBy: 'ops', active: true });
  const gateway = new AdapterGateway(undefined, (() => { let n = 0; return () => `corr-${++n}`; })()); gateway.register(new RadiologyAdapter(svc, store));
  let k = 0;
  const ctx: World['ctx'] = (x = {}) => ({ scope: { siteId: x.siteId ?? 'siteIND', organizationId: x.org ?? (x.siteId === 'siteDEPT' ? 'orgDEPT' : 'orgIND'), branchId: x.branch === undefined ? 'B1' : x.branch, product: 'RADIOLOGY', source: 'DIRECT' }, c: { locale: 'en', actor: { kind: x.kind ?? 'PASSPORT', subjectId: x.subject ?? 'p1' }, idempotencyKey: x.key ?? `k${++k}` } });
  const call: World['call'] = (op, input, x) => { const c = ctx(x); return gateway.call(c.scope, op, c.c, input); };
  return { svc, gateway, store, centre, vault, scanner, payments, flags, clock, ctx, call, staff: (sub, org = 'orgIND', branches = ['B1']) => ({ sub, organizationId: org, branchIds: branches }) };
}
