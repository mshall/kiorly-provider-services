/** Pure rules of the lab-order relay (contracts 1.18.0). No I/O, so every rule is unit tested. */
export const rootOf = (labOrderId: string): string => labOrderId.replace(/:v\d+$/, '');
/** The id this version carries in the contract: the order id for version 1, `<orderId>:v<N>` later. */
export const contractId = (root: string, version: number): string => (version <= 1 ? root : `${root}:v${version}`);

export interface RelayOrder { labOrderId: string; version: number; sub: string; issuerKind: string; clinicId: string; priority: string; collectionType: string; tests: unknown; prescriber: unknown; digestSha256: string; trustLevel: string; validUntil: Date | null; issuedAt: Date }

/** The LabOrderIssued data for an order Kiorly itself issued (telemedicine, external doctor). The patient reference is the Kiorly subject, the same value the booking sends as the patient's externalId. */
export function issuedDataFor(o: RelayOrder, consentToken: string): Record<string, unknown> {
  const tests = (o.tests as { code?: string; loincNum?: string; nameEn: string; nameAr?: string; specimenType?: string; fasting?: boolean }[]).map((t) => ({ ...(t.code ? { code: t.code } : {}), ...(t.loincNum ? { loincNum: t.loincNum } : {}), nameEn: t.nameEn, ...(t.nameAr ? { nameAr: t.nameAr } : {}), ...(t.specimenType ? { specimenType: t.specimenType } : {}), ...(typeof t.fasting === 'boolean' ? { fasting: t.fasting } : {}) }));
  const p = (o.prescriber ?? {}) as Record<string, unknown>;
  return {
    labOrderId: contractId(rootOf(o.labOrderId), o.version), issuerKind: o.issuerKind, clinicId: o.clinicId, patientRef: o.sub, version: o.version, priority: o.priority, collectionType: o.collectionType, tests,
    ...(o.validUntil ? { validUntil: o.validUntil.toISOString() } : {}), issuedAt: o.issuedAt.toISOString(), digestSha256: o.digestSha256, trustLevel: o.trustLevel,
    prescriber: { id: p.id, ...(p.name ? { name: p.name } : {}), ...(p.nameAr ? { nameAr: p.nameAr } : {}), licenceNo: p.licenceNo, licenceVerified: p.licenceVerified === true, ...(p.profession ? { profession: p.profession } : {}), ...(p.specialty ? { specialty: p.specialty } : {}) },
    consentToken,
  };
}

/** Lab event types the ordering Clinic must hear about (contracts 1.17/1.18). Anything else is never forwarded. */
export const CLINIC_FORWARDED = ['LabOrderStatusChanged', 'LabResultReleased', 'LabStructuredResultsShared', 'LabCriticalEscalated', 'LabReportRevoked', 'LabReportCorrected'] as const; // LabReportCorrected: the Clinic accepts it since G-P0-01 (lab-results.service)
export type ClinicForwarded = (typeof CLINIC_FORWARDED)[number];

/**
 * What the Clinic receives about its own order. The Kiorly subject never travels: `patientRef` is replaced by the Clinic's own patient reference when Kiorly knows it (an order the
 * Clinic issued through the event feed), else it is dropped. `sourceRef` and `labOrderId` are the Clinic's order id so the Clinic can place the event; `clinicId` is the issuing clinic.
 */
export function forClinic(type: ClinicForwarded, data: Record<string, any>, o: { labOrderId: string; clinicId: string }, clinicPatientRef: string | null): Record<string, unknown> {
  const { patientRef: _drop, ...rest } = data;
  const out: Record<string, unknown> = { ...rest, clinicId: o.clinicId, ...(clinicPatientRef ? { patientRef: clinicPatientRef } : {}) };
  if (type === 'LabOrderStatusChanged') { out.sourceRef = o.labOrderId; out.labOrderId = o.labOrderId; out.source = 'KIORLY_CLINIC'; }
  else out.labOrderId = o.labOrderId;
  return out;
}

/** Orders whose results the issuing Clinic may receive: the Clinic itself issued (event feed) or the Clinic's doctor issued it through Kiorly telemedicine. An external doctor's order never goes to a Clinic. */
export const reportsBackToClinic = (issuerKind: string): boolean => issuerKind === 'KIORLY_CLINIC' || issuerKind === 'KIORLY_TELEMEDICINE';
