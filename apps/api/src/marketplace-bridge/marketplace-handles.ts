import { SVC } from '@kiorly/platform/common/ports/service-handles';
import type { GrowthOwnerPort } from '@kiorly/platform/common/ports/growth-owner.port';
import type { ReviewsPublicPort } from '@kiorly/platform/common/ports/reviews-public.port';

/**
 * Types of the marketplace-owned service handles that provider code injects (`ServiceHandles[key]`). In the monolith the owning marketplace module augments this
 * interface with its own class; this repository does not contain those modules, so it declares the SHAPE the provider code actually calls, and nothing more.
 * Adding a method here is a contract change with the marketplace owner (see docs/SEPARATION_BRIDGE.md).
 */
export interface AvailabilityHandle {
  publicDecision(market: string, o?: { district?: string; providerId?: string; mode?: string; operationClass?: string; product?: string; [k: string]: unknown }): Promise<Record<string, any>>;
  assertBookingOpen(market: string, o?: { district?: string; mode?: string; operationClass?: string; product?: string }): Promise<void>;
}
export interface PassportLaunchHandle { assertAllowed(scope: Record<string, unknown>, ...rest: unknown[]): Promise<void> }
export interface TrustHandle {
  complain(sub: string, i: { category: string; body: string; bookingId?: string }): Promise<any>;
  /** The one writer of the review invitation (DEFECT-13): keyed per booking, so a retry converges. Answers APPLIED or UNKNOWN_BOOKING. */
  onInvitationEligible(data: { externalReference: string; occurredAt?: string; params?: Record<string, unknown> }): Promise<string>;
}
export interface FeedbackHandle {
  registerGuard(guard: (review: any) => Promise<unknown> | unknown): void;
  receivedFor(type: string, ref: string): Promise<any>;
  replyFor(type: string, ref: string, id: string, ...rest: unknown[]): Promise<any>;
}
/** Optional fraud scoring of widget traffic (marketplace growth). Absent here: the widget guard treats it as optional. */
export interface FraudScorerHandle { onWidgetDenied(i: { org: string | null; origin: string | null | undefined; reason: string }): Promise<unknown>; originThrottled(origin: string | null | undefined): Promise<boolean> }
export interface SurgicalCareHandle { registerSchedule(schedule: unknown): void }
export interface RecordsHandle { upload(sub: string, doc: any): Promise<any> }
export interface ConfigReadersHandle { record(source: string, update: Record<string, unknown>): Promise<void> }
export type PolicyNowHandle = (name: string, ...rest: unknown[]) => unknown;

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    availability: AvailabilityHandle;
    passportLaunch: PassportLaunchHandle;
    trust: TrustHandle;
    feedback: FeedbackHandle;
    surgicalCare: SurgicalCareHandle;
    records: RecordsHandle;
    configReaders: ConfigReadersHandle;
    policyNow: PolicyNowHandle;
    fraudScorer: FraudScorerHandle;
    growthOwner: GrowthOwnerPort;
    reviewsPublic: ReviewsPublicPort;
  }
}

/** How each handle behaves while the marketplace does not serve it over a signed port: `deny` rejects (fail closed), `ignore` is a no-op (registration or telemetry only). */
export type HandleMode = 'deny' | 'ignore';
export const BRIDGED_HANDLES: Record<string, { token: symbol; methods: Record<string, HandleMode>; fn?: true }> = {
  availability: { token: SVC.availability, methods: { publicDecision: 'deny', assertBookingOpen: 'deny' } },
  passportLaunch: { token: SVC.passportLaunch, methods: { assertAllowed: 'deny' } },
  trust: { token: SVC.trust, methods: { complain: 'deny', onInvitationEligible: 'deny' } },
  feedback: { token: SVC.feedback, methods: { registerGuard: 'ignore', receivedFor: 'deny', replyFor: 'deny' } },
  surgicalCare: { token: SVC.surgicalCare, methods: { registerSchedule: 'ignore' } },
  records: { token: SVC.records, methods: { upload: 'deny' } },
  configReaders: { token: SVC.configReaders, methods: { record: 'ignore' } },
  growthOwner: { token: SVC.growthOwner, methods: { slugSnapshot: 'deny', widgetPolicy: 'deny' } },
  reviewsPublic: { token: SVC.reviewsPublic, methods: { publicSummary: 'deny', orgFeedback: 'deny' } },
};
