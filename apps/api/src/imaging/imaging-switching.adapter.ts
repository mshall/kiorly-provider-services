import { Injectable } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { HttpImagingAdapter } from './imaging-http.adapter';
import { MockImagingAdapter } from './imaging-mock.adapter';
import { ImagingBookRequest, ImagingPort } from './imaging.port';

/** IMAGING_PORT: the mock centre unless KX_IMAGING_HTTP_ENABLED (read per call, so the flag can be switched without a restart and tests can toggle it). */
@Injectable()
export class SwitchingImagingAdapter implements ImagingPort {
  constructor(private readonly mock: MockImagingAdapter, private readonly http: HttpImagingAdapter) {}
  private get p(): ImagingPort { return cfg().imagingHttpEnabled ? this.http : this.mock; }
  facilities() { return this.p.facilities(); }
  services(facilityId: string) { return this.p.services(facilityId); }
  slots(facilityId: string, serviceId: string, from: string, to: string) { return this.p.slots(facilityId, serviceId, from, to); }
  book(req: ImagingBookRequest) { return this.p.book(req); }
  cancel(sourceRef: string) { return this.p.cancel(sourceRef); }
  relayReferralEvent(envelope: Record<string, unknown>, ctx?: { facilityId: string }) { return this.p.relayReferralEvent(envelope, ctx); }
  patientReports(facilityId: string, patient: { externalId: string }) { return this.p.patientReports(facilityId, patient); }
  patientReport(facilityId: string, patient: { externalId: string }, reportId: string) { return this.p.patientReport(facilityId, patient, reportId); }
  patientReportImages(facilityId: string, patient: { externalId: string }, reportId: string) { return this.p.patientReportImages(facilityId, patient, reportId); }
  patientReportShare(facilityId: string, patient: { externalId: string }, reportId: string, req: { audience: 'REFERRER' | 'THIRD_PARTY'; expiresInHours: number }) { return this.p.patientReportShare(facilityId, patient, reportId, req); }
}
