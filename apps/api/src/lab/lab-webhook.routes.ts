import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { SINK_CONSENT_REVOKED, type ConsentRevocationSink } from '@kiorly/platform/common/ports/patient-identity-sinks';
import { LabOrderRelayService } from './lab-order-relay.service';
import { LabService } from './lab.service';
import { NurseLabRelayService } from './nurse-lab-relay.service';

/** The Lab zone's inbound webhook routes (the wallet and identity events that also touch the marketplace vault live in diagnostics, reaching the lab through LAB_CLINIC_RELAY). */
@Injectable()
export class LabWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, lab: LabService, nurseLab: NurseLabRelayService, orders: LabOrderRelayService) {
    const consent: ConsentRevocationSink = { handles: (p) => p === 'RECORD_SHARE_LAB_RESULTS', onClinicConsentRevoked: (a) => orders.onClinicConsentRevoked(a.patientId, a.consentId) };
    registry.addSink(SINK_CONSENT_REVOKED, consent);
    registry.on('LabOrderPlaced', async (env) => { // KNLAB01: Kiorly Nurse (edition of Kiorly Clinic) hands a collected sample to a lab; Kiorly marketplace relays it (Clinic-edition hand-offs are acknowledged and ignored)
      const data = env.data ?? {};
      const o = await nurseLab.onOrderPlaced({ ...(data as any), orderId: data.orderId ?? env.aggregateId });
      return o === 'APPLIED' || o === 'REFUSED' ? 'APPLIED' : 'IGNORED';
    });
    registry.on('LabResultReleased', async (env, ctx) => {
      const data = env.data ?? {};
      const nurse = await nurseLab.onResultReleased({ orderId: data.orderId, reportId: data.reportId, reportVersion: data.reportVersion, signedAt: data.signedAt, secureLink: data.secureLink }, ctx);
      const o = await lab.onResultReleased({ patientRef: data.patientRef, reportId: data.reportId, orderId: data.orderId, labId: data.labId, reportVersion: data.reportVersion, signedAt: data.signedAt, secureLink: data.secureLink, channels: data.channels }, ctx); // vault link for a linked Kiorly patient (consented channel only)
      await lab.forwardToClinic(env.type, data, env.eventId); // contracts 1.18.0: a Clinic-issued order's doctor hears about it (the Kiorly subject never travels)
      if (nurse === 'APPLIED') return 'APPLIED';
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
    registry.on('LabOrderStatusChanged', async (env, ctx) => {
      const data = env.data ?? {};
      const nurse = await nurseLab.onStatusChanged({ orderId: data.orderId, sourceRef: data.sourceRef, nextStatus: data.nextStatus }, ctx);
      if (nurse !== 'UNKNOWN_ORDER') return nurse; // a Nurse hand-off: never also a Kiorly booking
      const o = await lab.onStatusChanged({ orderId: data.orderId, sourceRef: data.sourceRef, nextStatus: data.nextStatus }, ctx);
      await lab.forwardToClinic(env.type, data, env.eventId); // sourceRef becomes the Clinic's order id on the way
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNKNOWN_ORDER' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
    registry.on('LabCriticalEscalated', async (env) => { // contracts 1.17.0: a critical result passed its acknowledgement deadline; the ordering doctor is told through the Clinic (ids and level only, never values)
      const o = await lab.forwardToClinic(env.type, env.data ?? {}, env.eventId);
      return o === 'APPLIED' ? 'APPLIED' : 'IGNORED';
    });
    registry.on('LabCriticalAcknowledged', async (env) => { // contracts 1.18.0: the doctor acknowledged in the Clinic; the lab that raised the alert is told so it stops escalating
      const o = await lab.relayCriticalAck(env as any);
      return o === 'APPLIED' ? 'APPLIED' : 'IGNORED';
    });
    registry.on(['LabOrderIssued', 'LabOrderCancelled', 'LabOrderSuperseded'], async (env) => { // contracts 1.17.0: a Clinic-issued electronic order, kept for its LINKED patient and handed to the lab the patient picks
      const o = await lab.onClinicOrderEvent(env.type as any, env as any);
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
  }
}
