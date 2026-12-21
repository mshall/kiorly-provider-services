import { Injectable } from '@nestjs/common';
import { ImagingBookRequest, ImagingFacilityFacts, ImagingPort, ImagingPortError, ImagingServiceFacts, type PortReportDocument, type PortReportSummary } from './imaging.port';

const FUTURE = new Date(Date.now() + 400 * 86400_000).toISOString();

/**
 * Mocked kiorly-radiology adapter. SYNTHETIC data only (no real centre, patient or licence number), in memory, no network. Tests mutate `state` (switches, outages, refusals)
 * to exercise the marketplace; the demo seed uses the defaults. It mimics the real product's contract: the centre re-verifies the referral digest and refuses a booking whose
 * switches are off, and `book` is idempotent on `sourceRef`.
 */
/** A synthetic released report held by the mock centre. */
export interface MockReport { facilityId: string; externalId: string; reportId: string; state: 'RELEASED' | 'SUPERSEDED'; doc: PortReportDocument }

@Injectable()
export class MockImagingAdapter implements ImagingPort {
  state = MockImagingAdapter.fresh();
  static fresh() {
    const facilities: ImagingFacilityFacts[] = [
      { facilityId: 'mock-rad-1', name: 'Mock Nile Imaging Centre', nameAr: 'مركز النيل التجريبي للأشعة', governorate: 'Cairo', area: 'Nasr City', licenceNo: 'MOCK-FAC-001', licenceValidUntil: FUTURE, radiationLicenceNo: 'MOCK-RAD-001', radiationLicenceValidUntil: FUTURE, modalities: ['XR', 'US', 'CT', 'MR'] },
      { facilityId: 'mock-rad-2', name: 'Mock Delta Ultrasound Clinic', nameAr: 'عيادة الدلتا التجريبية للموجات فوق الصوتية', governorate: 'Dakahlia', area: 'Mansoura', licenceNo: 'MOCK-FAC-002', licenceValidUntil: FUTURE, modalities: ['US'] },
    ];
    const on = { organization: true, branch: true, department: true, service: true };
    const services: ImagingServiceFacts[] = [
      { serviceId: 'mock-svc-xr', facilityId: 'mock-rad-1', modality: 'XR', code: 'XR-CHEST', nameEn: 'Chest X-ray (PA)', nameAr: 'أشعة سينية على الصدر', priceMinor: 40000, currency: 'EGP', switches: { ...on } },
      { serviceId: 'mock-svc-ct', facilityId: 'mock-rad-1', modality: 'CT', code: 'CT-HEAD', nameEn: 'CT head', nameAr: 'أشعة مقطعية على الرأس', priceMinor: 220000, currency: 'EGP', switches: { ...on } },
      { serviceId: 'mock-svc-us', facilityId: 'mock-rad-1', modality: 'US', code: 'US-ABD', nameEn: 'Abdominal ultrasound', nameAr: 'موجات فوق صوتية على البطن', priceMinor: 60000, currency: 'EGP', switches: { ...on } },
      { serviceId: 'mock-svc-us2', facilityId: 'mock-rad-2', modality: 'US', code: 'US-OB', nameEn: 'Obstetric ultrasound', nameAr: 'موجات فوق صوتية للحمل', priceMinor: 50000, currency: 'EGP', switches: { ...on } },
    ];
    return { facilities, services, bookings: new Map<string, { bookingRef: string; req: ImagingBookRequest; cancelled: boolean }>(), relayed: [] as Record<string, unknown>[], outage: false, refuseBook: null as string | null, sent: 0, reports: [] as MockReport[], imagesOffered: true, shares: [] as { shareId: string; reportId: string; audience: string }[] };
  }
  reset() { this.state = MockImagingAdapter.fresh(); }
  private guard() { if (this.state.outage) throw new ImagingPortError('CENTRE_UNREACHABLE', true); }

  async facilities() { this.guard(); return this.state.facilities.map((f) => ({ ...f })); }
  async services(facilityId: string) { this.guard(); return this.state.services.filter((s) => s.facilityId === facilityId).map((s) => ({ ...s, switches: { ...s.switches } })); }
  async slots(facilityId: string, serviceId: string, from: string, to: string) {
    this.guard();
    if (!this.state.services.some((s) => s.facilityId === facilityId && s.serviceId === serviceId)) throw new ImagingPortError('SERVICE_NOT_FOUND');
    const out: { startsAt: string; endsAt: string }[] = [];
    const f = new Date(from); const t = new Date(to);
    for (let d = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate(), 9)); d < t && out.length < 40; d = new Date(d.getTime() + 30 * 60_000)) {
      if (d < f) continue;
      // Opening hours are 09:00-15:00. A `from` late in the day walks past midnight: without this, 00:00 was offered and then refused by book (409), so a
      // booking made between 23:30 and 00:00 UTC always failed.
      if (d.getUTCHours() < 9) { d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 30)); continue; }
      if (d.getUTCHours() >= 15) { d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 8, 30)); continue; }
      out.push({ startsAt: d.toISOString(), endsAt: new Date(d.getTime() + 30 * 60_000).toISOString() });
    }
    return out;
  }
  async book(req: ImagingBookRequest) {
    this.guard();
    const have = this.state.bookings.get(req.sourceRef);
    if (have) return { bookingRef: have.bookingRef, status: 'CONFIRMED' as const, created: false };
    if (this.state.refuseBook) throw new ImagingPortError(this.state.refuseBook);
    const svc = this.state.services.find((s) => s.facilityId === req.facilityId && s.serviceId === req.serviceId);
    if (!svc) throw new ImagingPortError('SERVICE_NOT_FOUND');
    if (Object.values(svc.switches).some((v) => !v)) throw new ImagingPortError('MARKETPLACE_SWITCH_OFF'); // the centre applies its own switches too
    if (!req.referral?.referralId || !/^[a-f0-9]{64}$/.test(req.referral.digestSha256)) throw new ImagingPortError('REFERRAL_REQUIRED');
    const bookingRef = `mock-rb-${this.state.bookings.size + 1}`;
    this.state.bookings.set(req.sourceRef, { bookingRef, req, cancelled: false });
    this.state.sent++;
    return { bookingRef, status: 'CONFIRMED' as const, created: true };
  }
  async cancel(sourceRef: string) {
    this.guard();
    const b = this.state.bookings.get(sourceRef);
    if (b) b.cancelled = true;
    return { status: 'CANCELLED' as const };
  }
  async relayReferralEvent(envelope: Record<string, unknown>) {
    this.guard();
    const dup = this.state.relayed.some((e) => e.eventId === envelope.eventId);
    if (!dup) this.state.relayed.push(envelope);
    return { duplicate: dup };
  }

  /** Test helper: a released synthetic report for a patient. */
  release(r: { facilityId?: string; externalId: string; reportId?: string; state?: 'RELEASED' | 'SUPERSEDED'; modality?: string; language?: string; impression?: string }) {
    const reportId = r.reportId ?? `mock-rep-${this.state.reports.length + 1}`;
    const doc: PortReportDocument = { centreName: 'Mock Nile Imaging Centre', patientName: 'Synthetic Patient', patientDob: '1990-01-01', accession: `MOCK-ACC-${this.state.reports.length + 1}`, modality: r.modality ?? 'CT', procedure: 'CT head', language: r.language ?? 'en',
      technique: 'Non-contrast axial.', findings: 'No acute abnormality (synthetic).', impression: r.impression ?? 'Normal study (synthetic).', versionNo: 1, kind: 'FINAL', reason: null, signedBy: 'Dr Synthetic', signedAt: new Date().toISOString(), contentHash: 'c'.repeat(64), verificationCode: 'MOCK-VERIFY-1', verifyUrl: 'https://mock.invalid/verify?code=MOCK-VERIFY-1', state: r.state ?? 'RELEASED' };
    this.state.reports.push({ facilityId: r.facilityId ?? 'mock-rad-1', externalId: r.externalId, reportId, state: r.state ?? 'RELEASED', doc });
    return reportId;
  }
  private own(facilityId: string, externalId: string, reportId: string) {
    const r = this.state.reports.find((x) => x.facilityId === facilityId && x.externalId === externalId && x.reportId === reportId);
    if (!r) throw new ImagingPortError('REPORT_NOT_FOUND'); // unknown, someone else's and unreleased all look the same
    return r;
  }
  async patientReports(facilityId: string, patient: { externalId: string }): Promise<PortReportSummary[]> {
    this.guard();
    return this.state.reports.filter((r) => r.facilityId === facilityId && r.externalId === patient.externalId).map((r) => ({ reportId: r.reportId, versionNo: r.doc.versionNo, state: r.state, accession: r.doc.accession, modality: r.doc.modality, signedAt: r.doc.signedAt }));
  }
  async patientReport(facilityId: string, patient: { externalId: string }, reportId: string) {
    this.guard();
    const r = this.own(facilityId, patient.externalId, reportId);
    return { document: { ...r.doc }, imagesAvailable: this.state.imagesOffered };
  }
  async patientReportImages(facilityId: string, patient: { externalId: string }, reportId: string) {
    this.guard();
    const r = this.own(facilityId, patient.externalId, reportId);
    if (r.state !== 'RELEASED') throw new ImagingPortError('REPORT_NOT_FOUND');
    if (!this.state.imagesOffered) throw new ImagingPortError('IMAGES_NOT_OFFERED');
    return { viewerUrl: `https://mock.invalid/viewer?token=mock-${reportId}`, expiresInSeconds: 300 };
  }
  async patientReportShare(facilityId: string, patient: { externalId: string }, reportId: string, req: { audience: 'REFERRER' | 'THIRD_PARTY'; expiresInHours: number }) {
    this.guard();
    const r = this.own(facilityId, patient.externalId, reportId);
    if (r.state !== 'RELEASED') throw new ImagingPortError('REPORT_NOT_RELEASED');
    const shareId = `mock-share-${this.state.shares.length + 1}`;
    this.state.shares.push({ shareId, reportId, audience: req.audience });
    return { shareId, url: `https://mock.invalid/shared#${shareId}`, expiresAt: new Date(Date.now() + req.expiresInHours * 3600_000).toISOString() };
  }
}
