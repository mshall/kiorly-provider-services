import type { Answers, FormTemplateView, PlanView, Programme, ProviderTarget, ScorePoint, Slot, VerticalProduct } from './vertical-core';

/**
 * Port to a Kiorly vertical product's cross-product API (`/vertical/v1`, signed like the marketplace API). Contracts 1.56.0 `openapi/kiorly-verticals.v1` defines
 * holds, form template and submission, and plan acceptance; the reads marked PROPOSED (providers, services, slots, forms due, plans, programmes, adherence,
 * family view) are the additive 1.57.0 routes asked of the coordinator. The patient travels only as the organisation-local pseudonym (`patientRef`), never by name.
 * A refusal is a thrown VerticalPortError: `transient` for outages (the app says "try again"), otherwise the provider's code (FEATURE_DISABLED with its key, SLOT_UNAVAILABLE...).
 */
export const VERTICAL_PORT = Symbol('VERTICAL_PORT');
export class VerticalPortError extends Error {
  constructor(readonly code: string, message: string, readonly transient = false, readonly status?: number, readonly details?: Record<string, unknown>) { super(message); }
}

export interface ProviderFacts { orgRef: string; registrationId: string | null; product: VerticalProduct; name: string; nameAr?: string; area?: string; areaAr?: string; timezone: string; homeVisits: boolean }
export interface ServiceFacts { serviceRef: string; name: string; nameAr?: string; durationMinutes: number; atHome: boolean; priceMinor: number | null; currency: string; depositMinor: number | null; /** Radiology: modalities that need a referral are not self-bookable (FD-R03) and are never listed here. */ selfBookable: boolean }
export interface HoldFacts { holdId: string; status: 'HELD' | 'CONFIRMED' | 'EXPIRED' | 'RELEASED'; expiresAt: string; bookingRef?: string; depositRequiredMinor?: number; currency?: string }
export interface FormDue { templateRef: string; version: number; kind: FormTemplateView['kind']; title: string; titleAr?: string; dueBy?: string; reason: 'BEFORE_VISIT' | 'OUTCOME_CHECK' | 'CONSENT'; lastSubmittedAt?: string; scores?: ScorePoint[] }
export interface FamilyViewFacts {
  schedule: { ref: string; startsAt: string; endsAt: string; state: string; kind: 'VISIT' | 'SHIFT' }[];
  carePlan: { title: string; titleAr?: string; goals: string[]; goalsAr?: string[] } | null;
  visitSummaries: { ref: string; at: string; summary: string; summaryAr?: string }[];
  invoices: { invoiceRef: string; issuedAt: string; totalMinor: number; balanceMinor: number; currency: string }[];
}
export interface VerticalPort {
  /** PROPOSED 1.57.0 GET /providers: organisations of this product that take online bookings. */
  providers(product: VerticalProduct): Promise<ProviderFacts[]>;
  /** PROPOSED 1.57.0 GET /services. */
  services(t: ProviderTarget): Promise<ServiceFacts[]>;
  /** PROPOSED 1.57.0 GET /slots?serviceRef&from&to. */
  slots(t: ProviderTarget, serviceRef: string, from: string, to: string): Promise<Slot[]>;
  /** 1.56.0 POST /holds (idempotent on holdRef). */
  createHold(t: ProviderTarget, b: { holdRef: string; serviceRef: string; startsAt: string; endsAt: string; clinicianRef?: string; patientRef: string; channel: string }): Promise<HoldFacts>;
  /** 1.56.0 POST /holds/{holdId}/confirm. */
  confirmHold(t: ProviderTarget, holdId: string): Promise<HoldFacts>;
  /** 1.56.0 DELETE /holds/{holdId}. */
  releaseHold(t: ProviderTarget, holdId: string): Promise<void>;
  /** PROPOSED 1.57.0 GET /patients/{patientRef}/forms-due (intake, consent, and outcome questionnaires with past scores for T02). */
  formsDue(t: ProviderTarget, patientRef: string): Promise<FormDue[]>;
  /** 1.56.0 GET /forms/templates/{templateRef}. */
  formTemplate(t: ProviderTarget, templateRef: string): Promise<FormTemplateView>;
  /** 1.56.0 POST /forms/templates/{templateRef}/submissions. */
  submitForm(t: ProviderTarget, templateRef: string, b: { version: number; patientRef: string; answers: Answers; signedName?: string; wordingSha256: string; channel: string; submittedAt: string }): Promise<{ submissionId: string; answersSha256: string; score?: ScorePoint }>;
  /** PROPOSED 1.57.0 GET /patients/{patientRef}/plans. */
  plans(t: ProviderTarget, patientRef: string): Promise<PlanView[]>;
  /** 1.56.0 POST /plans/{planRef}/acceptance (PLAN_CHANGED when the version or digest moved). */
  acceptPlan(t: ProviderTarget, planRef: string, b: { planVersion: number; estimateSha256: string; acceptedAt: string; patientRef: string }): Promise<void>;
  /** PROPOSED 1.57.0 GET /patients/{patientRef}/programmes. */
  programmes(t: ProviderTarget, patientRef: string): Promise<Programme[]>;
  /** PROPOSED 1.57.0 POST /programmes/{programmeRef}/adherence (idempotent on tickRef). */
  logAdherence(t: ProviderTarget, programmeRef: string, b: { patientRef: string; date: string; exerciseRef: string; done: number; tickRef: string }): Promise<void>;
  /** PROPOSED 1.57.0 GET /patients/{patientRef}/family-view (the provider checks nurse.family_portal; Kiorly holds the owner's grant). */
  familyView(t: ProviderTarget, patientRef: string, grantRef: string): Promise<FamilyViewFacts>;
}
