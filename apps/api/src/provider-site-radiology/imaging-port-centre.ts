import { IMAGING_PORT, ImagingPortError, type ImagingPort, type ImagingServiceFacts } from '../imaging/imaging-public';
import { MODALITY_CLASSES, type Booking, type CentreProfile, type DeviceClass, type Downtime, type Equipment, type ExamType, type ModalityClass, type Reservation, type Room, type RoutedCheck, type StaffMember, type StudyFacts } from './radiology-site-core';
import { CentreUnavailableError, type CentreCapability, type CentreScope, type RadiologyCentrePort, type ReleasedReport } from './radiology-site.ports';

const unsupported = (c: CentreCapability): never => { throw new CentreUnavailableError('CENTRE_CAPABILITY_UNSUPPORTED', c); };
const externalId = (subjectKey: string): string => (subjectKey.startsWith('sub:') ? subjectKey.slice(4) : unsupported('REPORTS'));

/**
 * Bridge to the EXISTING imaging port (the same one the Marketplace imaging booking uses; MOCK until KX_IMAGING_HTTP_ENABLED). It supplies what that port already exposes: the
 * examination catalogue (services), released reports and the study-bound viewer. Everything the partner contract does not carry yet (centre profile, equipment, roster,
 * reservations, work items, study facts) answers CENTRE_CAPABILITY_UNSUPPORTED, so a site bound only to this bridge cannot publish a booking journey: it fails closed, never fakes.
 */
export class ImagingPortCentre implements RadiologyCentrePort {
  constructor(private readonly port: ImagingPort, private readonly now: () => Date = () => new Date()) {}
  capabilities(): ReadonlySet<CentreCapability> { return new Set<CentreCapability>(['EXAM_CATALOG', 'REPORTS', 'VIEWER']); }
  private async guard<T>(fn: () => Promise<T>): Promise<T> { try { return await fn(); } catch (e) { if (e instanceof ImagingPortError) { if (e.transient) throw new CentreUnavailableError('CENTRE_UNREACHABLE'); throw e; } throw e; } }
  async exams(scope: CentreScope): Promise<ExamType[]> {
    const svc = await this.guard(() => this.port.services(scope.facilityId));
    const branchIds = scope.branchId ? [scope.branchId] : [scope.facilityId];
    return svc.map((s: ImagingServiceFacts) => ({
      examRef: s.serviceId, modality: ((MODALITY_CLASSES as readonly string[]).includes(s.modality) ? s.modality : 'OTHER') as ModalityClass, code: s.code, name: { en: s.nameEn, ...(s.nameAr ? { ar: s.nameAr } : {}) }, bodyPart: null,
      active: Object.values(s.switches).every(Boolean), branchIds, priceBasis: s.priceMinor === undefined ? 'QUOTE_ON_REVIEW' : 'FIXED', priceMinor: s.priceMinor ?? null, currency: s.currency ?? 'EGP', durationMinutes: 30, contrast: false,
      preparation: null, insurance: { accepted: [], preApprovalRequired: false }, referralRequired: true,
    }));
  }
  profile(): Promise<CentreProfile> { return Promise.resolve(unsupported('EXAM_CATALOG')); }
  equipment(): Promise<{ equipment: Equipment[]; rooms: Room[]; downtime: Downtime[]; openingHours: { startHour: number; endHour: number } }> { return Promise.resolve(unsupported('EQUIPMENT')); }
  roster(): Promise<StaffMember[]> { return Promise.resolve(unsupported('ROSTER')); }
  bookings(): Promise<Booking[]> { return Promise.resolve(unsupported('RESERVATIONS')); }
  hold(): Promise<{ held: true }> { return Promise.resolve(unsupported('RESERVATIONS')); }
  confirmHold(): Promise<{ confirmed: boolean }> { return Promise.resolve(unsupported('RESERVATIONS')); }
  release(): Promise<void> { return Promise.resolve(unsupported('RESERVATIONS')); }
  move(_s: CentreScope, _r: string, _t: Reservation): Promise<{ moved: boolean }> { return Promise.resolve(unsupported('RESERVATIONS')); }
  submitWorkItem(_s: CentreScope, _w: { checks: readonly RoutedCheck[] }): Promise<{ centreRef: string; accession: string | null }> { return Promise.resolve(unsupported('WORK_ITEMS')); }
  study(): Promise<StudyFacts | null> { return Promise.resolve(unsupported('STUDIES')); }
  private async released(scope: CentreScope, accession: string, subjectKey: string) {
    const patient = { externalId: externalId(subjectKey) };
    const list = await this.guard(() => this.port.patientReports(scope.facilityId, patient));
    const latest = list.filter((r) => r.accession === accession && r.state === 'RELEASED').sort((a, b) => b.versionNo - a.versionNo)[0];
    return latest ? { patient, latest } : null;
  }
  async report(scope: CentreScope, accession: string, subjectKey: string): Promise<ReleasedReport | null> {
    const hit = await this.released(scope, accession, subjectKey); if (!hit) return null;
    const d = await this.guard(() => this.port.patientReport(scope.facilityId, hit.patient, hit.latest.reportId));
    return { version: hit.latest.versionNo, state: 'RELEASED', releasedAt: hit.latest.signedAt ?? this.now().toISOString(), document: { language: d.document.language, technique: d.document.technique, findings: d.document.findings, impression: d.document.impression, verificationCode: d.document.verificationCode, signedBy: d.document.signedBy } };
  }
  async viewer(scope: CentreScope, v: { accession: string; subjectKey: string; device: DeviceClass }): Promise<{ url: string; expiresAt: string } | null> {
    const hit = await this.released(scope, v.accession, v.subjectKey); if (!hit) return null;
    try {
      const r = await this.guard(() => this.port.patientReportImages(scope.facilityId, hit.patient, hit.latest.reportId));
      return { url: r.viewerUrl, expiresAt: new Date(this.now().getTime() + r.expiresInSeconds * 1000).toISOString() };
    } catch (e) { if (e instanceof ImagingPortError && e.code === 'IMAGES_NOT_OFFERED') return null; throw e; }
  }
}
export { IMAGING_PORT };
