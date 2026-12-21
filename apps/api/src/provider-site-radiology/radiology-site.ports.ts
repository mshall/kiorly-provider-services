import type { JourneyState } from '../provider-sites/provider-sites-public';
import type {
  Booking, CentreProfile, CheckKind, DeviceClass, Downtime, DocumentKind, Equipment, ExamType, InsuranceState, ModalityClass, PatientAnswers, RadiologyState, Reservation, Room, RoutedCheck, ShareGrant, StaffMember, StudyFacts,
  FinancialScope,
} from './radiology-site-core';

/** What the site knows about the call; resolved by the engine from the verified site, never from the client. */
export interface CentreScope { siteId: string; organizationId: string; branchId: string | null; facilityId: string }

export const CENTRE_CAPABILITIES = ['EXAM_CATALOG', 'EQUIPMENT', 'ROSTER', 'RESERVATIONS', 'WORK_ITEMS', 'STUDIES', 'REPORTS', 'VIEWER'] as const;
export type CentreCapability = (typeof CENTRE_CAPABILITIES)[number];
export class CentreUnavailableError extends Error { constructor(readonly code: 'CENTRE_UNREACHABLE' | 'CENTRE_CAPABILITY_UNSUPPORTED', readonly capability?: CentreCapability) { super(code); } }

export interface ReleasedReport { version: number; state: 'RELEASED' | 'WITHDRAWN'; releasedAt: string; /** the sealed document as the centre issues it: signed text plus verification code, never images */ document: { language: string; technique: string; findings: string; impression: string; verificationCode: string; signedBy: string } }

/**
 * The radiology product (RIS/PACS, `kiorly-radiology`) as the provider site sees it. The centre owns the examination, the images and the report; the adapter never copies images and
 * never stores report text. A bound implementation either talks to the centre (HTTP, behind the existing imaging link) or, until the centre exposes a capability, throws
 * CentreUnavailableError('CENTRE_CAPABILITY_UNSUPPORTED', capability) and the adapter answers with a typed refusal, not a fake success.
 */
export interface RadiologyCentrePort {
  capabilities(): ReadonlySet<CentreCapability>;
  profile(scope: CentreScope): Promise<CentreProfile>;
  exams(scope: CentreScope): Promise<ExamType[]>;
  equipment(scope: CentreScope): Promise<{ equipment: Equipment[]; rooms: Room[]; downtime: Downtime[]; openingHours: { startHour: number; endHour: number } }>;
  roster(scope: CentreScope): Promise<StaffMember[]>;
  /** Bookings and holds currently on the branch's machines, rooms and staff. */
  bookings(scope: CentreScope, from: string, to: string): Promise<Booking[]>;
  /** Atomic and idempotent per requestId: the second caller for the same machine/room/staff window gets SLOT_TAKEN. */
  hold(scope: CentreScope, r: { requestId: string; reservation: Reservation; expiresAt: string }): Promise<{ held: true } | { held: false; reason: 'SLOT_TAKEN' | 'RESOURCE_UNAVAILABLE' }>;
  confirmHold(scope: CentreScope, requestId: string): Promise<{ confirmed: boolean }>;
  release(scope: CentreScope, requestId: string): Promise<void>;
  move(scope: CentreScope, requestId: string, to: Reservation): Promise<{ moved: boolean }>;
  /** The work item staff see in the centre's own worklist: checks routed to qualified roles. Idempotent per requestId. */
  submitWorkItem(scope: CentreScope, w: { requestId: string; correlationId: string; examRef: string; subjectKey: string; checks: readonly RoutedCheck[]; payer: PatientAnswers['payer']; insuranceRef: string | null; financial: FinancialScope }): Promise<{ centreRef: string; accession: string | null }>;
  study(scope: CentreScope, accession: string): Promise<StudyFacts | null>;
  report(scope: CentreScope, accession: string, subjectKey: string): Promise<ReleasedReport | null>;
  /** Short-lived, study-bound, single-use viewer reference on the centre's viewer origin; null when the centre does not offer images in the patient app. */
  viewer(scope: CentreScope, v: { accession: string; subjectKey: string; device: DeviceClass }): Promise<{ url: string; expiresAt: string } | null>;
}

export interface PaymentReferencePort {
  /** Idempotent per requestId. The amount is the server-side quote; the payee comes from the request's effective financial scope. Mock provider on TEST. */
  reference(r: { requestId: string; amountMinor: number; currency: string; financial: FinancialScope }): Promise<{ reference: string; expiresAt: string; provider: string }>;
}
export interface FlagPort { isOn(key: string, orgId: string): Promise<boolean> }
export interface ScannerPort { scan(sha256: string, bytes: Buffer): Promise<'CLEAN' | 'REJECTED' | 'PENDING'> }
export interface VaultPort { put(r: { siteId: string; requestId: string; documentId: string; bytes: Buffer }): Promise<{ storageRef: string }> }
export interface Clock { now(): Date }

// ───────────────────────── persisted records ─────────────────────────
export interface CentreLink { siteId: string; organizationId: string; branchId: string | null; facilityId: string; mode: 'INDEPENDENT_CENTRE' | 'INTERNAL_DEPARTMENT'; linkedBy: string; active: boolean }
export interface QuoteRecord { quoteId: string; siteId: string; organizationId: string; branchId: string; examRef: string; modality: ModalityClass; payer: PatientAnswers['payer']; amountMinor: number; currency: string; priceBasis: string; financial: FinancialScope; validUntil: string; subjectKey: string | null }
export interface DocumentRecord { documentId: string; requestId: string; siteId: string; kind: DocumentKind; mime: string; sizeBytes: number; sha256: string; storageRef: string; scan: 'PENDING' | 'CLEAN' | 'REJECTED'; submittedBy: string; createdAt: string }
export interface IncidentRecord { incidentId: string; requestId: string; kind: 'STUDY_MISMATCH' | 'STUDY_MISSING' | 'RESERVATION_LOST' | 'MACHINE_DOWNTIME' | 'REPORT_REVISED' | 'CENTRE_UNREACHABLE'; detail: Record<string, unknown>; at: string; resolvedAt: string | null }
export interface RequestRecord {
  requestId: string; siteId: string; organizationId: string; branchId: string; facilityId: string; correlationId: string;
  subjectKey: string; actorKind: 'GUEST' | 'PASSPORT' | 'DELEGATE';
  examRef: string; modality: ModalityClass; quoteId: string; answers: PatientAnswers; insuranceRef: string | null; insurance: InsuranceState;
  amountMinor: number; currency: string; financial: FinancialScope; mode: 'INDEPENDENT_CENTRE' | 'INTERNAL_DEPARTMENT'; brandingSource: string;
  reservation: Reservation | null; holdExpiresAt: string | null;
  checks: RoutedCheck[]; unroutable: CheckKind[];
  journey: JourneyState; radiology: RadiologyState;
  accession: string | null; centreRef: string | null; paymentReference: string | null;
  incidents: IncidentRecord[]; compensations: string[]; version: number; createdAt: string; updatedAt: string;
}
export type RecordKind = 'QUOTE' | 'REQUEST' | 'DOCUMENT' | 'SHARE' | 'SHARE_TOKEN' | 'IDEM' | 'AUDIT';
/**
 * Generic document store keyed by (kind, scope, key). `scope` is the site id for everything except IDEM and cross-site lookups. Create is insert-if-absent; update is compare-and-set on `version`.
 * The unique key, not application code, decides a race.
 */
export interface RadiologySiteStore {
  centreLink(siteId: string): Promise<CentreLink | null>;
  saveCentreLink(l: CentreLink): Promise<void>;
  create<T>(kind: RecordKind, scope: string, key: string, data: T, status?: string): Promise<boolean>;
  read<T>(kind: RecordKind, scope: string, key: string): Promise<{ data: T; version: number } | null>;
  update<T>(kind: RecordKind, scope: string, key: string, data: T, expectedVersion: number, status?: string): Promise<boolean>;
  list<T>(kind: RecordKind, scope: string, f?: { status?: string; keyPrefix?: string; limit?: number }): Promise<Array<{ key: string; data: T; version: number }>>;
}
export type { ShareGrant };
