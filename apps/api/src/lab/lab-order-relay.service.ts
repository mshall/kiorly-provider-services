import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { newId } from '@kiorly/platform/common/ids';
import { PartnerHttpError } from '@kiorly/platform/common/partner-http';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { consentTokenFor } from '@kiorly/platform/common/lab-order-token';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { KiorlyClient, KiorlyHttpError } from '@kiorly/platform/kiorly-link/kiorly-public';
import type { LabOrder } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { LabClient } from './lab.client';
import { CLINIC_FORWARDED, type ClinicForwarded, contractId, forClinic, issuedDataFor, reportsBackToClinic, rootOf } from './lab-order-relay.core';

const FLAG_ORDERS = 'kiorly.lab_orders';
type Outcome = 'APPLIED' | 'IGNORED' | 'UNMAPPED_PATIENT';
const env = (type: string, aggregateId: string, data: Record<string, unknown>, eventId: string, target: 'LAB' | 'KIORLY_CLINIC') => ({ eventId, type, aggregateType: type === 'LabCriticalAcknowledged' ? 'CriticalAlert' : 'LabOrderDocument', aggregateId, target, occurredAt: new Date().toISOString(), data });

/**
 * Kiorly as the relay between the ordering Clinic and the laboratory (contracts 1.18.0). Nothing here decides anything clinical or chargeable: it carries the issuer's signed order to
 * the lab the patient chose, carries the lab's events about that order back to the issuing Clinic, and carries the doctor's critical-result acknowledgement to the lab.
 *  - An order the Clinic issued arrives as LabOrderIssued/Cancelled/Superseded on the signed Kiorly webhook; it is stored for a LINKED patient only (anything else is not stored) and only with `kiorly.lab_orders` ON.
 *  - The order goes to a laboratory only when the patient books it there (never broadcast), with the issuer's own envelope and digest; the lab verifies, Kiorly does not.
 *  - Lab events go back to the Clinic only for orders a Clinic issued; the Kiorly subject never travels. A Clinic that cannot be reached makes the webhook fail so the lab's outbox retries.
 */
@Injectable()
export class LabOrderRelayService {
  private readonly log = new Logger('lab-order-relay');
  constructor(private readonly prisma: PrismaService, private readonly lab: LabClient, private readonly clinic: KiorlyClient, private readonly engagement: EngagementService, private readonly flags: FlagsService) {}

  // ───────── Clinic order events (webhook intake) ─────────
  private async linkFor(patientRef: string, clinicId: string) {
    const links = await this.prisma.kiorlyPatientLink.findMany({ where: { kiorlyPatientId: patientRef, clinicId, status: 'LINKED' } });
    return links.length === 1 ? links[0]! : null; // none or ambiguous: not stored (fail closed)
  }

  async onClinicOrderEvent(type: 'LabOrderIssued' | 'LabOrderCancelled' | 'LabOrderSuperseded', e: { eventId?: string; data?: Record<string, any> } & Record<string, any>): Promise<Outcome> {
    const d = e.data ?? {};
    if (typeof d.labOrderId !== 'string' || !Number.isInteger(d.version) || typeof d.clinicId !== 'string' || typeof d.patientRef !== 'string') return 'IGNORED';
    const root = rootOf(d.labOrderId);
    if (type === 'LabOrderIssued') {
      if (d.issuerKind !== 'KIORLY_CLINIC' || typeof d.digestSha256 !== 'string' || !Array.isArray(d.tests) || !d.tests.length) return 'IGNORED';
      const link = await this.linkFor(d.patientRef, d.clinicId);
      if (!link) return 'UNMAPPED_PATIENT';
      const market = (await this.prisma.patientProfile.findUnique({ where: { sub: link.sub }, select: { market: true } }))?.market ?? 'EG';
      if (!(await this.flags.isEnabled(FLAG_ORDERS, { market }))) return 'IGNORED'; // launch-locked: nothing is stored while the capability is off
      const have = await this.prisma.labOrder.findUnique({ where: { labOrderId_version: { labOrderId: root, version: d.version } } });
      if (have) return 'IGNORED'; // first writer wins: an order already registered (for example through the telemedicine route) is never overwritten
      await this.prisma.$transaction(async (tx) => {
        await tx.labOrder.updateMany({ where: { labOrderId: root, version: { lt: d.version }, status: 'ISSUED' }, data: { status: 'SUPERSEDED', supersededBy: contractId(root, d.version) } });
        await tx.labOrder.create({ data: { id: newId('kx_lo'), labOrderId: root, version: d.version, sub: link.sub, dependantId: link.dependantId, issuerKind: 'KIORLY_CLINIC', clinicId: d.clinicId, priority: d.priority ?? 'ROUTINE', collectionType: d.collectionType ?? 'EITHER', tests: d.tests, prescriber: d.prescriber ?? undefined, digestSha256: d.digestSha256, trustLevel: d.trustLevel ?? 'PLATFORM_ATTESTED', validUntil: d.validUntil ? new Date(d.validUntil) : null, issuedAt: new Date(d.issuedAt ?? Date.now()), issuedEnvelopeEnc: encryptField(JSON.stringify({ eventId: e.eventId, type, aggregateType: 'LabOrderDocument', aggregateId: root, target: 'LAB', occurredAt: e.occurredAt ?? new Date().toISOString(), data: d })) } });
      });
      await this.engagement.notify(link.sub, { kind: 'LAB_ORDER_ISSUED', dedupeKey: `LAB_ORDER_ISSUED:${root}:${d.version}` });
      return 'APPLIED';
    }
    const rows = await this.prisma.labOrder.findMany({ where: { labOrderId: root, clinicId: d.clinicId, issuerKind: { in: ['KIORLY_CLINIC', 'KIORLY_TELEMEDICINE'] }, version: { lte: d.version } } }); // the issuing clinic only, for orders it issued itself or through its telemedicine visit
    if (!rows.length) return 'IGNORED';
    const live = rows.filter((r) => r.status === 'ISSUED');
    if (type === 'LabOrderCancelled') await this.prisma.labOrder.updateMany({ where: { id: { in: live.map((r) => r.id) } }, data: { status: 'CANCELLED', cancelReason: ['ISSUED_IN_ERROR', 'CLINICAL_CHANGE', 'PATIENT_REQUEST', 'DUPLICATE', 'OTHER'].includes(d.reasonCode) ? d.reasonCode : 'OTHER' } });
    else await this.prisma.labOrder.updateMany({ where: { id: { in: live.map((r) => r.id) } }, data: { status: 'SUPERSEDED', supersededBy: typeof d.supersededBy === 'string' ? d.supersededBy : null } });
    // a lab that already holds this order is told (it stops what has not started); a lab that was never given it is not
    for (const r of rows) await this.lifecycleToLab(r, type, e.eventId ?? `${type}:${d.labOrderId}`, d);
    return 'APPLIED';
  }

  /**
   * The Clinic withdrew RECORD_SHARE_LAB_RESULTS (same rule as radiology referrals, G-P0-02): every live order that Clinic issued for the patient is cancelled exactly as a
   * Clinic cancellation would be, so it can no longer be booked or sent to a lab, and a lab that already holds it is told. A later grant does not bring it back (the Clinic
   * issues again). Orders are found through the patient links, not through the tenant's listed clinics, so a Clinic with no marketplace listing is covered too.
   */
  async onClinicConsentRevoked(patientId: string, consentId: string): Promise<Outcome> {
    if (!patientId) return 'IGNORED';
    const links = await this.prisma.kiorlyPatientLink.findMany({ where: { kiorlyPatientId: patientId } });
    if (!links.length) return 'UNMAPPED_PATIENT';
    const live = await this.prisma.labOrder.findMany({ where: { OR: links.map((l) => ({ sub: l.sub, clinicId: l.clinicId })), issuerKind: { in: ['KIORLY_CLINIC', 'KIORLY_TELEMEDICINE'] }, status: 'ISSUED' } });
    let applied = false;
    for (const o of live) {
      const labOrderId = contractId(rootOf(o.labOrderId), o.version);
      const o2 = await this.onClinicOrderEvent('LabOrderCancelled', { eventId: `consent:${consentId}:${labOrderId}`, data: { labOrderId, clinicId: o.clinicId, patientRef: patientId, version: o.version, reasonCode: 'PATIENT_REQUEST', cancelledAt: new Date().toISOString() } });
      if (o2 === 'APPLIED') applied = true;
    }
    return applied ? 'APPLIED' : 'IGNORED';
  }

  /** Lifecycle of a booked order to the lab that received it. Best effort per lab; a transient failure throws so the sender retries. */
  private async lifecycleToLab(order: LabOrder, type: string, eventId: string, data: Record<string, unknown>) {
    if (!order.labBookingId) return;
    const b = await this.prisma.labBooking.findUnique({ where: { id: order.labBookingId } });
    if (!b?.partnerOrderId || ['REJECTED', 'CANCELLED'].includes(b.status)) return;
    try { await this.lab.relayOrderEvent(env(type, rootOf(order.labOrderId), data, `${eventId}:lab`, 'LAB'), b.registrationId); } catch (err) { if (err instanceof PartnerHttpError) this.log.warn(`lab refused ${type} for ${order.id}: ${err.code ?? err.status}`); else throw err; }
  }

  // ───────── order to the lab the patient chose ─────────
  /** The LabOrderIssued envelope for this order exactly as its issuer signed it (Clinic: the stored envelope; Kiorly-issued: built from the stored snapshot). */
  envelopeFor(o: LabOrder): ReturnType<typeof env> {
    if (o.issuedEnvelopeEnc) { const e = JSON.parse(decryptField(o.issuedEnvelopeEnc)); return { ...e, target: 'LAB' }; }
    const data = issuedDataFor({ ...o, labOrderId: o.labOrderId } as never, consentTokenFor(o.digestSha256, o.sub));
    return env('LabOrderIssued', rootOf(o.labOrderId), data, `evt_lo_${createHash('sha256').update(`${o.id}`).digest('hex').slice(0, 24)}`, 'LAB');
  }
  async sendOrderToLab(o: LabOrder, registrationId: string | null) {
    const e = this.envelopeFor(o);
    await this.lab.relayOrderEvent(e, registrationId);
    return { labOrderId: (e.data as any).labOrderId as string, version: o.version, digestSha256: o.digestSha256 };
  }

  // ───────── Lab events back to the ordering Clinic ─────────
  async forwardToClinic(type: string, data: Record<string, any>, eventId: string | undefined): Promise<Outcome> {
    if (!(CLINIC_FORWARDED as readonly string[]).includes(type)) return 'IGNORED';
    const b = await this.prisma.labBooking.findFirst({ where: { labOrderId: { not: null }, OR: [...(data.orderId ? [{ partnerOrderId: String(data.orderId) }] : []), ...(data.sourceRef ? [{ id: String(data.sourceRef) }] : [])] } });
    if (!b?.labOrderId) return 'IGNORED';
    const o = await this.prisma.labOrder.findUnique({ where: { id: b.labOrderId } });
    if (!o || !reportsBackToClinic(o.issuerKind)) return 'IGNORED';
    const clinicRef = o.issuedEnvelopeEnc ? ((JSON.parse(decryptField(o.issuedEnvelopeEnc)).data?.patientRef as string | undefined) ?? null) : null;
    const out = forClinic(type as ClinicForwarded, data, { labOrderId: contractId(rootOf(o.labOrderId), o.version), clinicId: o.clinicId }, clinicRef);
    try {
      await this.clinic.request({ method: 'POST', path: '/lab-order-documents/events', body: { type, ...(eventId ? { eventId } : {}), data: out }, clinicId: o.clinicId });
      return 'APPLIED';
    } catch (err) {
      if (err instanceof KiorlyHttpError) { this.log.warn(`clinic ${o.clinicId} answered ${err.status} ${err.code ?? ''} to ${type}`); return 'IGNORED'; } // a definitive no (unknown order, clinic mismatch): retrying cannot help
      throw err; // unreachable clinic: the webhook fails so the lab re-sends
    }
  }

  // ───────── critical acknowledgement Clinic -> Lab ─────────
  /** The doctor's acknowledgement goes to the lab that raised the alert. An acknowledgement that cannot be matched is NOT sent anywhere (the lab keeps escalating). */
  async relayCriticalAck(e: { eventId?: string; data?: Record<string, any> } & Record<string, any>): Promise<Outcome> {
    const d = e.data ?? {};
    if (typeof d.alertId !== 'string' || typeof d.clinicId !== 'string') return 'IGNORED';
    const root = typeof d.labOrderId === 'string' ? rootOf(d.labOrderId) : null;
    const bookings = await this.prisma.labBooking.findMany({ where: { labOrderId: { not: null }, partnerOrderId: { not: null }, OR: [...(d.orderId ? [{ partnerOrderId: String(d.orderId) }] : []), ...(root ? [{ labOrderId: { in: (await this.prisma.labOrder.findMany({ where: { labOrderId: root, clinicId: d.clinicId }, select: { id: true } })).map((x) => x.id) } }] : [])] } });
    const b = bookings.find((x) => !d.orderId || x.partnerOrderId === d.orderId) ?? null;
    if (!b) return 'IGNORED';
    const o = await this.prisma.labOrder.findUnique({ where: { id: b.labOrderId! } });
    if (!o || o.clinicId !== d.clinicId || !reportsBackToClinic(o.issuerKind)) return 'IGNORED'; // only the issuing clinic acknowledges for its own order
    try {
      await this.lab.relayCriticalAck({ ...e, target: 'LAB', data: { ...d, orderId: b.partnerOrderId, labOrderId: contractId(rootOf(o.labOrderId), o.version) } } as never, b.registrationId);
      return 'APPLIED';
    } catch (err) {
      if (err instanceof PartnerHttpError) { this.log.warn(`lab did not accept the acknowledgement: ${err.code ?? err.status}`); return 'IGNORED'; }
      throw err;
    }
  }
}
