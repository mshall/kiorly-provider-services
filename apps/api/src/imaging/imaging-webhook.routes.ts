import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { SINK_CONSENT_REVOKED, type ConsentRevocationSink } from '@kiorly/platform/common/ports/patient-identity-sinks';
import { ImagingService } from './imaging.service';

/** The Imaging zone's inbound webhook routes and its consent-revocation sink (radiology referrals purge). */
@Injectable()
export class ImagingWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, imaging: ImagingService) {
    registry.on(['RadiologyReferralIssued', 'RadiologyReferralCancelled', 'RadiologyReferralSuperseded'], async (env) => { // contracts 1.19.0: a Clinic-issued electronic radiology referral, kept for its LINKED patient
      const o = await imaging.onReferralEvent(env.type as any, env as any);
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
    registry.on('RadiologyReportReleased', async (env, ctx) => { // contracts 1.19.0: ids and sealed hash only. Only from the signed `radiology` source (a Clinic-signed forgery is not routed)
      if (ctx.source !== 'radiology') return 'IGNORED';
      const o = await imaging.onReportReleased(env as any, ctx.registrationId);
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNKNOWN_BOOKING' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
    registry.on('RadiologyCriticalFindingEscalated', async (env, ctx) => { // contracts 1.19.0: audit fact only; the escalation chain lives in the radiology product
      if (ctx.source !== 'radiology') return 'IGNORED';
      return (await imaging.onCriticalEscalated(env as any, ctx.registrationId)) === 'APPLIED' ? 'APPLIED' : 'IGNORED';
    });
    registry.permitSourceEvents('radiology', ['RadiologyReportReleased', 'RadiologyCriticalFindingEscalated']); // R-P0-10: the signed radiology source may send report events only
    const sink: ConsentRevocationSink = { handles: (p) => p === 'RECORD_SHARE_RADIOLOGY_REFERRALS', onClinicConsentRevoked: (a) => imaging.onClinicConsentRevoked(a.patientId, a.clinics, a.consentId) };
    registry.addSink(SINK_CONSENT_REVOKED, sink);
  }
}
