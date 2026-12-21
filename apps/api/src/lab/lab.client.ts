import { Injectable } from '@nestjs/common';
import { partnerRequest } from '@kiorly/platform/common/partner-http';
import type { ProductAcquisitionBlockOut } from '@kiorly/platform/common/ports/growth.port';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';

/**
 * Kiorly Lab integration API client (kiorly-contracts openapi/kiorly-lab.v1.openapi.json; KX-07 KLORD02, KLCRIT02/03). Same HMAC scheme;
 * connection from the PartnerRegistry, path prefix `/api/v1/integration/v1`. The client key binds the lab tenant (no org header); the lab
 * (branch) is `labId`. Results return only as the LabResultReleased event (signed report version + secure link).
 *
 *   GET  /tests?q&labId                   test catalogue with authoritative prices
 *   POST /tests/quote                     authoritative prices for test codes (+ collection fee)
 *   GET  /labs/{labId}/slots              collection slots: collectionType=HOME|WALK_IN, from, to
 *   POST /orders            sourceRef = Kiorly booking id (idempotent)   create the lab order
 *   POST /orders/{sourceRef}/cancel
 */
@Injectable()
export class LabClient {
  constructor(private readonly registry: PartnerRegistry) {}
  /** `registrationId` = the registration that owns the lab (per-registration routing); omitted/null = legacy first-active / env default. */
  private conn(registrationId?: string | null) { return this.registry.conn('LAB', registrationId); }
  async tests(q: { q?: string; labId?: string }, registrationId?: string | null) { return partnerRequest<{ items: LabTestDto[] }>(await this.conn(registrationId), { method: 'GET', path: '/tests', query: q }); }
  async quote(body: { labId: string; testCodes: string[]; collectionType: string }, registrationId?: string | null) { return partnerRequest<{ tests: { code: string; name: string; nameAr?: string; priceMinor: number }[]; collectionFeeMinor: number }>(await this.conn(registrationId), { method: 'POST', path: '/tests/quote', body }); }
  async slots(labId: string, q: { collectionType: string; from: string; to: string; tests?: string }, registrationId?: string | null) { return partnerRequest<{ slots: { startsAt: string; endsAt: string }[] }>(await this.conn(registrationId), { method: 'GET', path: `/labs/${encodeURIComponent(labId)}/slots`, query: q }); }
  /** Idempotent on `sourceRef` (= Kiorly booking id); the lab answers its internal order id and status (never REJECTED: refusals are 4xx). */
  async createOrder(key: string, body: LabOrderIntent, registrationId?: string | null) { return partnerRequest<{ orderId: string; orderNumber?: string; status: string; created?: boolean }>(await this.conn(registrationId), { method: 'POST', path: '/orders', body, idempotencyKey: key }); }
  /** Contracts 1.17/1.18: the issuer's LabOrderIssued / Cancelled / Superseded envelope, verified and stored by the lab (never creates a lab order by itself). Idempotent on the event id. */
  async relayOrderEvent(envelope: Record<string, unknown>, registrationId?: string | null) { return partnerRequest<{ duplicate?: boolean; status?: string }>(await this.conn(registrationId), { method: 'POST', path: '/lab-order-events', body: envelope, idempotencyKey: String(envelope.eventId) }); }
  /** G-P1-07 (contracts 1.42.0): LabResultDeliveryHeld / LabResultDeliveryResolved to the lab that released the result (kiorly-lab 30bf1be, /integration/v1/result-delivery-events). */
  async relayResultDeliveryEvent(envelope: Record<string, unknown>, registrationId?: string | null) { return partnerRequest<{ applied?: boolean; duplicate?: boolean }>(await this.conn(registrationId), { method: 'POST', path: '/result-delivery-events', body: envelope, idempotencyKey: String(envelope.eventId) }); }
  /** Contracts 1.18.0: the ordering doctor's acknowledgement of a critical result. 404 when the lab cannot match it (it then keeps escalating). */
  async relayCriticalAck(envelope: Record<string, unknown>, registrationId?: string | null) { return partnerRequest<{ acknowledged: boolean; duplicate: boolean }>(await this.conn(registrationId), { method: 'POST', path: '/critical-acknowledgements', body: envelope, idempotencyKey: String(envelope.eventId) }); }
  /** ADR-087: the platform's facility verification decision (two different reviewer references to approve). The Lab applies its own rules and answers the resulting state. */
  async facilityDecision(body: Record<string, unknown>, registrationId?: string | null) { return partnerRequest<{ state?: string }>(await this.conn(registrationId), { method: 'POST', path: '/facility/decision', body }); }
  /** `sourceRef` = Kiorly booking id. 409/422 when the specimen was already collected. */
  async cancelOrder(sourceRef: string, _reason: string, registrationId?: string | null) { return partnerRequest<{ orderId: string; status: string }>(await this.conn(registrationId), { method: 'POST', path: `/orders/${encodeURIComponent(sourceRef)}/cancel`, body: {} }); }
}

/** Kiorly booking -> Lab inbound order (strict contract shape; no clinical data, identity checked again at collection). */
export interface LabOrderIntent {
  sourceRef: string; labId: string;
  patient: { fullName: string; phone?: string; externalId: string; dateOfBirth?: string; sex?: 'M' | 'F' | 'OTHER' | 'UNKNOWN'; preferredLocale?: 'ar' | 'en' };
  testCodes: string[];
  collection: { type: 'IN_LAB' | 'HOME'; address?: string; windowStart: string; windowEnd: string; contactPhone?: string };
  consentChannels: string[]; // KIORLY_VAULT (spelled per PARTNER_WIRE_NAMES, see wireEnum)
  /** Contracts 1.18.0: the electronic lab order this booking fulfils; the lab verifies digest, version and validity and refuses (fail closed) when it cannot. */
  electronicOrder?: { labOrderId: string; version: number; digestSha256: string };
  /** Contracts 1.18.0: the vault's consent reference for this booking (the patient asked for the result in the Kiorly vault). Without it the lab sends no values, only the PHI-free link. */
  vaultConsentToken?: string;
  /** GRW-P4-B2 optional acquisition block (contracts 1.12.0 `ProductAcquisitionBlock`). Never patient data; can only describe, never add a fee. */
  acquisition?: ProductAcquisitionBlockOut;
}
/** Arabic fields are optional (contracts 1.8.0): when the lab holds none the patient apps show the English `name` / `preparation` / `sampleType`. */
export interface LabTestDto { labId: string; labName: string; code: string; name: string; nameAr?: string; priceMinor: number; sampleType?: string; sampleTypeAr?: string; homeCollection: boolean; preparation?: string; preparationAr?: string; /** Optional, lab-declared (not in contract 1.8 yet): typical turnaround in hours. Absent = unknown, ranked after known values. */ turnaroundHours?: number; /** Optional: tests that must be processed together (coordinated specimen) */ coordinatedWith?: string[] }
