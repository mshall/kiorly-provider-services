import type { MarketplaceSwitches, Modality } from './imaging-core';

/**
 * Port to the radiology product (kiorly-radiology API). The MOCK adapter is the default; G-XP-01 adds the HTTP adapter (imaging-http.adapter.ts) behind KX_IMAGING_HTTP_ENABLED,
 * selected per call by SwitchingImagingAdapter behind the IMAGING_PORT token without touching the service.
 */
export interface ImagingFacilityFacts {
  facilityId: string; name: string; nameAr?: string; governorate?: string; area?: string;
  licenceNo?: string; licenceValidUntil?: string; radiationLicenceNo?: string; radiationLicenceValidUntil?: string;
  modalities: Modality[];
}
export interface ImagingServiceFacts {
  serviceId: string; facilityId: string; modality: Modality; code: string; nameEn: string; nameAr?: string; priceMinor?: number; currency?: string;
  /** The four switches the centre's radiology product reports (organisation, branch, department, service). Most restrictive wins on Kiorly. */
  switches: MarketplaceSwitches;
}
export interface ImagingBookRequest {
  sourceRef: string; facilityId: string; serviceId: string; slotStartsAt: string;
  patient: { externalId: string };
  /** Required: self-booking is blocked for every modality (FD-R03). The centre verifies it again. */
  referral: { referralId: string; version: number; digestSha256: string; /** the patient's consent token from RadiologyReferralIssued (the real centre checks it by hash) */ consentToken?: string };
  /** The RadiologyReferralIssued envelope as Kiorly received it: the real centre books only against a referral in its own inbox, so the HTTP adapter delivers it first (deduped on eventId). */
  referralEnvelope?: Record<string, unknown>;
}
/** A released report as the centre reports it to its own patient (the sealed document: signed text, seal hash, public verification code). Kiorly proxies it and never stores it. */
export interface PortReportSummary { reportId: string; versionNo: number; state: 'RELEASED' | 'SUPERSEDED'; accession: string; modality: string; signedAt: string | null }
export interface PortReportDocument {
  centreName: string; /** the mock only: the real centre (contracts 1.36.0 ReportRead) sends no name or date of birth; apps show the Kiorly profile */ patientName?: string; patientDob?: string; accession: string; modality: string; procedure: string; language: 'en' | 'ar' | string;
  technique: string; findings: string; impression: string; versionNo: number; kind: string; reason?: string | null; signedBy: string; signedAt: string; contentHash: string; verificationCode: string; verifyUrl: string; state: string;
}
export interface ImagingPort {
  facilities(): Promise<ImagingFacilityFacts[]>;
  services(facilityId: string): Promise<ImagingServiceFacts[]>;
  slots(facilityId: string, serviceId: string, from: string, to: string): Promise<{ startsAt: string; endsAt: string }[]>;
  /** Idempotent on `sourceRef`. A refusal is a thrown ImagingPortError, never a status. */
  book(req: ImagingBookRequest): Promise<{ bookingRef: string; status: 'CONFIRMED' | 'REQUESTED'; created: boolean }>;
  cancel(sourceRef: string): Promise<{ status: 'CANCELLED' }>;
  /** Hands the issuer's referral lifecycle event to the centre that holds the booking (best effort per centre). */
  relayReferralEvent(envelope: Record<string, unknown>, ctx?: { facilityId: string }): Promise<{ duplicate: boolean }>;
  /**
   * Patient results (centre side: GET /v1/me/reports/*). `patient.externalId` is the Kiorly subject the booking was made with; a real adapter exchanges it for the patient's per-centre token
   * through Passport and never sends one patient's identity on another's behalf. A report that is not released, or belongs to someone else, is a PORT error `REPORT_NOT_FOUND`.
   */
  patientReports(facilityId: string, patient: { externalId: string }): Promise<PortReportSummary[]>;
  patientReport(facilityId: string, patient: { externalId: string }, reportId: string): Promise<{ document: PortReportDocument; imagesAvailable: boolean }>;
  /** Short-lived, study-bound, read-only image access. Refused (`IMAGES_NOT_OFFERED`) when the centre does not offer images in the patient app. */
  patientReportImages(facilityId: string, patient: { externalId: string }, reportId: string): Promise<{ viewerUrl: string; expiresInSeconds: number }>;
  /** The patient shares their own released report; the centre records consent and returns a link that expires (1 to 168 hours). */
  patientReportShare(facilityId: string, patient: { externalId: string }, reportId: string, req: { audience: 'REFERRER' | 'THIRD_PARTY'; expiresInHours: number }): Promise<{ shareId: string; url: string; expiresAt: string }>;
}
export const IMAGING_PORT = Symbol('IMAGING_PORT');

export class ImagingPortError extends Error {
  constructor(readonly code: string, readonly transient = false) { super(code); }
}
