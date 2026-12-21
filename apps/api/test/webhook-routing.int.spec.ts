import { createCtx, TestCtx } from './harness';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';

/**
 * Provider-side half of the webhook routing contract (service separation). The Kiorly webhook receiver routes every event type through a registry; each service
 * registers the events it OWNS. Here: the events the PROVIDER service owns are all registered (and the ones the marketplace owns are NOT, so an event is never
 * handled by two services), the restricted sources keep their allow-lists, an unknown event is acknowledged and ignored. The marketplace asserts its own half.
 * Also asserts, on the provider side, the admin route prefixes the provider serves (admin/onboarding*, admin/kiorly-plans): they exist and are role-guarded.
 */
describe('provider webhook routing: ownership of events and the admin route prefixes', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  const PROVIDER_OWNED = ["APPOINTMENT_CONFIRMED","APPOINTMENT_RESCHEDULED","AssessmentScored","CANCELLED_BY_CLINIC","CANCELLED_BY_PATIENT","CARE_PLAN_CONFIRMED","CARE_PLAN_ENDED","CHECKED_IN","CHECK_IN_REVERTED","COMMISSION_CHARGE_CREATED","COMMISSION_CHARGE_REVERSED","COMMISSION_CHARGE_STATUS_CHANGED","COMPLETED","CommunicationRequested","DispenseCompleted","FormSubmitted","HOME_VISIT_ABORTED_UNSAFE","HOME_VISIT_ASSIGNED","HOME_VISIT_EN_ROUTE","InsuranceClaimStateChanged","LISTING_STATUS_CHANGED","LabCriticalAcknowledged","LabCriticalEscalated","LabOrderCancelled","LabOrderIssued","LabOrderPlaced","LabOrderStatusChanged","LabOrderSuperseded","LabResultReleased","MARKETPLACE_BOOKING_CONFIRM_TIMEOUT","NO_SHOW","OrderOutForDelivery","OrderReady","OrderRejected","PROVIDER_PROFILE_UPDATED","PatientConsentGranted","PatientConsentRevoked","PatientIdentityMerged","ProviderVerificationUpdateRequested","RESCHEDULED","RadiologyCriticalFindingEscalated","RadiologyReferralCancelled","RadiologyReferralIssued","RadiologyReferralSuperseded","RadiologyReportReleased","SAFETY_ALERT_RAISED","SLOTS_CHANGED","SerialDispensed","VerticalBookingHeld","VerticalBookingHoldResolved","VerticalVisitOutcome","WAITLIST_OFFER","WAITLIST_OFFER_CREATED","WAITLIST_OFFER_EXPIRED"];
  const MARKETPLACE_OWNED = ["CorporateLeadReferred","LabReportCorrected","LabReportRevoked","LabStructuredResultsShared","PRESCRIPTION_SHARED","PROVIDER_PROMOTION_UPDATED","PrescriptionCancelled","PrescriptionClarificationAnswered","PrescriptionClarificationRequested","PrescriptionIssued","PrescriptionSuperseded","RECORD_SHARE_REVOKED","REVIEW_INVITATION_ELIGIBLE","REVIEW_REPLY_POSTED","RecallInstructionIssued","ReferralLinkCreated","ReferralLinkRevoked","ResultReviewed","SponsoredDiscountDebited","SponsoredDiscountReleased","SponsoredDiscountReserved","SponsoredDiscountReversed","VISIT_SUMMARY_SHARED"];

  it('every provider-owned event type has a handler (booking, vertical, lab, pharmacy, radiology, commission and waitlist events included)', () => {
    const reg = c.get(WebhookRouteRegistry);
    expect(PROVIDER_OWNED.filter((t) => !reg.has(t))).toEqual([]);
    expect(reg.has('telehealth.visit_started')).toBe(true);
    expect(PROVIDER_OWNED).toHaveLength(54);
  });
  it('marketplace-owned event types are NOT registered here (one owner per event; the marketplace registers them)', () => {
    const reg = c.get(WebhookRouteRegistry);
    expect(MARKETPLACE_OWNED.filter((t) => reg.has(t))).toEqual([]);
  });
  it('the restricted sources keep their allow-lists (radiology: report events, communication requests, vertical events; dental: vertical events only)', () => {
    const reg = c.get(WebhookRouteRegistry);
    for (const t of ['RadiologyReportReleased', 'RadiologyCriticalFindingEscalated', 'CommunicationRequested', 'FormSubmitted']) expect(reg.sourcePermits('radiology', t)).toBe(true);
    expect(reg.sourcePermits('dental', 'FormSubmitted')).toBe(true);
    for (const t of ['CommunicationRequested', 'RadiologyReportReleased', 'APPOINTMENT_CONFIRMED']) expect(reg.sourcePermits('dental', t)).toBe(false);
    expect(reg.sourcePermits('radiology', 'APPOINTMENT_CONFIRMED')).toBe(false);
  });
  it('an unknown event type is acknowledged and ignored', async () => {
    const r = await c.webhook('SOME_FUTURE_EVENT', {}, { eventId: 'ev_future_1' });
    expect(r.status).toBe(200); expect(r.body.status).toBe('IGNORED');
  });

  const PREFIXES = ['/api/v1/admin/onboarding/enrolments', '/api/v1/admin/onboarding/partners', '/api/v1/admin/onboarding/imports', '/api/v1/admin/onboarding/verification-updates', '/api/v1/admin/kiorly-plans', '/api/v1/admin/onboarding-kpis'];
  it.each(PREFIXES)('%s is served by the provider and guarded: anonymous 401, a patient 403, never 404', async (path) => {
    expect((await c.http().get(path)).status).toBe(401);
    const patient = await c.as('sub_amira');
    expect((await c.http().get(path).set(patient)).status).toBe(403);
  });
  it.each(PREFIXES)('%s answers an ops admin (the route exists and the role is accepted)', async (path) => {
    const admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    const r = await c.http().get(path).set(admin);
    expect([401, 403, 404]).not.toContain(r.status);
  });
});
