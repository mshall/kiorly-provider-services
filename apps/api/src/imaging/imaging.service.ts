import { Inject, Injectable, Logger } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { createHash } from 'node:crypto';
import { ApiError, badRequest, conflict, forbidden, notFound, unavailable, unprocessable } from '@kiorly/platform/common/errors';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { ImagingFacilityRecord, ImagingReferral } from '@kiorly/prisma-client';
import {
  IMAGING_FLAG, effectiveVerification, isModality, listableModalities, marketplaceDecision, referralRefusal, referralRoot, selfBookingAllowed, type Modality,
} from './imaging-core';
import { IMAGING_PORT, ImagingPort, ImagingPortError } from './imaging.port';
import { kiorlyPatientRef } from '@kiorly/platform/passport/passport-public';
import { HttpImagingAdapter } from './imaging-http.adapter';

export const FACILITY_ACTIONS = ['APPROVE', 'REJECT', 'SUSPEND', 'REINSTATE', 'REVOKE'] as const;
type Action = (typeof FACILITY_ACTIONS)[number];
type Outcome = 'APPLIED' | 'IGNORED' | 'UNMAPPED_PATIENT';
const FINAL = new Set(['CANCELLED', 'REPORT_RELEASED']);
const CANCEL_REASONS = ['ISSUED_IN_ERROR', 'CLINICAL_CHANGE', 'PATIENT_REQUEST', 'DUPLICATE', 'OTHER'];

/**
 * Imaging marketplace (R-P0-10; launch-locked `kiorly.radiology_bookings`, FD-R05). Kiorly owns centre verification, search and booking; the radiology product owns the
 * examination, the images and the report. Everything that reaches a centre goes through the ImagingPort, which is a MOCK until a real Kiorly Radiology adapter is approved.
 *  - Verification: a centre is listed only while VERIFIED (facility licence in date; ionising modalities also need a valid radiation licence). A sync never verifies.
 *  - Listing: a service is shown only when the framework decision is acceptNew (flag, then organisation, branch, department, service: most restrictive wins).
 *  - Booking: always against an ISSUED, unexpired referral of the same modality for the same patient (self-booking is blocked for every modality, FD-R03). No payment, price or commission is recorded (FD-R05).
 *  - Switching a level OFF never cancels work in progress: existing bookings stay readable and cancellable.
 */
@Injectable()
export class ImagingService {
  private readonly log = new Logger('imaging');
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly engagement: EngagementService, @Inject(IMAGING_PORT) private readonly port: ImagingPort, private readonly http: HttpImagingAdapter, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  private async market(sub: string) { return (await this.prisma.patientProfile.findUnique({ where: { sub }, select: { market: true } }))?.market ?? 'EG'; }
  private async port_<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof ImagingPortError) { if (e.transient) throw unavailable('IMAGING_UNAVAILABLE', 'The imaging centre could not be reached; try again', { retryable: true }); throw unprocessable(e.code, 'The imaging centre refused the request'); }
      throw e;
    }
  }
  private facts(r: ImagingFacilityRecord) { return { verification: r.verification, licenceNo: r.licenceNo, licenceValidUntil: r.licenceValidUntil, radiationLicenceNo: r.radiationLicenceNo, radiationLicenceValidUntil: r.radiationLicenceValidUntil, modalities: r.modalities }; }

  // ───────── centre records and verification (ops) ─────────
  /** Pulls the centres the radiology product reports. New centres start NOT_VERIFIED; an existing verification state is never changed by a sync (only declared facts are refreshed). */
  async sync(actor: string) {
    const list = await this.port_(() => this.port.facilities());
    let created = 0;
    for (const f of list) {
      const data = { name: f.name, nameAr: f.nameAr ?? null, governorate: f.governorate ?? null, area: f.area ?? null, modalities: f.modalities, licenceNo: f.licenceNo ?? null, licenceValidUntil: f.licenceValidUntil ? new Date(f.licenceValidUntil) : null, radiationLicenceNo: f.radiationLicenceNo ?? null, radiationLicenceValidUntil: f.radiationLicenceValidUntil ? new Date(f.radiationLicenceValidUntil) : null };
      const have = await this.prisma.imagingFacilityRecord.findUnique({ where: { facilityId: f.facilityId } });
      // a fact the centre did not send keeps its recorded value (the Radiology partner contract 1.35.0 sends no licence evidence)
      const sent = Object.fromEntries(Object.entries(data).filter(([k]) => k === 'name' || k === 'modalities' || (f as unknown as Record<string, unknown>)[k] !== undefined));
      // contracts 1.39.0: the centre sends its licence fields only while it has them recorded. Sent: they become the record (source RADIOLOGY_SYNC). Absent while the record
      // came from the centre: the centre no longer has them, so they are cleared and approval refuses LICENCE_MISSING_OR_EXPIRED (an absent field is never proof of a
      // valid licence). Absent while ops entered the evidence: the ops entry stays.
      if (f.licenceNo !== undefined || f.licenceValidUntil !== undefined) (sent as Record<string, unknown>).licenceSource = 'RADIOLOGY_SYNC';
      else if (have?.licenceSource === 'RADIOLOGY_SYNC') Object.assign(sent, { licenceNo: null, licenceValidUntil: null, licenceSource: null });
      if (f.radiationLicenceNo === undefined && f.radiationLicenceValidUntil === undefined && have?.licenceSource === 'RADIOLOGY_SYNC') Object.assign(sent, { radiationLicenceNo: null, radiationLicenceValidUntil: null });
      if (have) await this.prisma.imagingFacilityRecord.update({ where: { facilityId: f.facilityId }, data: sent });
      else { await this.prisma.imagingFacilityRecord.create({ data: { id: newId('kx_if'), facilityId: f.facilityId, ...data, ...(f.licenceNo !== undefined || f.licenceValidUntil !== undefined ? { licenceSource: 'RADIOLOGY_SYNC' } : {}) } }); created++; }
    }
    await this.prisma.auditLog.create({ data: { actor, action: 'imaging.facilities_synced', resource: 'ImagingFacilityRecord', resourceId: 'all', metadata: { count: list.length, created } } });
    return { synced: list.length, created };
  }

  async opsFacilities(verification?: string) {
    const rows = await this.prisma.imagingFacilityRecord.findMany({ orderBy: { name: 'asc' }, take: 200 });
    return rows.map((r) => this.opsView(r)).filter((r) => !verification || r.effectiveVerification === verification);
  }
  private opsView(r: ImagingFacilityRecord) { const ev = effectiveVerification(r); return { facilityId: r.facilityId, name: r.name, verification: r.verification, effectiveVerification: ev, licenceNo: r.licenceNo, licenceValidUntil: r.licenceValidUntil?.toISOString() ?? null, radiationLicenceValidUntil: r.radiationLicenceValidUntil?.toISOString() ?? null, licenceSource: r.licenceSource, licenceIssuer: r.licenceIssuer, licenceEvidenceBy: r.licenceEvidenceBy, declaredModalities: r.modalities, listableModalities: listableModalities(this.facts(r)), verifiedAt: r.verifiedAt?.toISOString() ?? null }; }

  async propose(actor: string, facilityId: string, b: { action?: string; note?: string }) {
    if (!(FACILITY_ACTIONS as readonly string[]).includes(b.action ?? '')) throw badRequest('INVALID_ACTION', `action must be one of ${FACILITY_ACTIONS.join(', ')}`);
    const action = b.action as Action;
    if (!(await this.prisma.imagingFacilityRecord.findUnique({ where: { facilityId } }))) throw notFound('FACILITY_NOT_FOUND', 'No record for this imaging centre');
    if (action !== 'APPROVE' && !b.note?.trim().length) throw badRequest('NOTE_REQUIRED', 'a reason is required for this decision');
    if (await this.prisma.imagingFacilityDecisionRequest.findFirst({ where: { facilityId, status: 'PENDING' } })) throw conflict('PROPOSAL_PENDING', 'This centre already has a pending decision proposal');
    const row = await this.prisma.imagingFacilityDecisionRequest.create({ data: { id: newId('kx_ifd'), facilityId, action, note: b.note?.trim().slice(0, 500) || null, proposedBy: actor } });
    await this.prisma.auditLog.create({ data: { actor, action: 'imaging.facility_decision_proposed', resource: 'ImagingFacilityDecisionRequest', resourceId: row.id, metadata: { facilityId, action } } });
    return this.reqView(row);
  }
  async proposals(status?: string) { return (await this.prisma.imagingFacilityDecisionRequest.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 100 })).map((r) => this.reqView(r)); }
  async cancelProposal(actor: string, id: string) {
    const r = await this.prisma.imagingFacilityDecisionRequest.findUnique({ where: { id } });
    if (!r) throw notFound('PROPOSAL_NOT_FOUND', 'Proposal not found');
    if (r.status !== 'PENDING') throw conflict('PROPOSAL_NOT_PENDING', `Proposal is ${r.status}`);
    return this.reqView(await this.prisma.imagingFacilityDecisionRequest.update({ where: { id }, data: { status: 'CANCELLED', decidedBy: actor, decidedAt: new Date() } }));
  }
  /** Checker: a DIFFERENT ops user. The state change and the audit row are one transaction; a decision the rules refuse is final (REFUSED) and the proposer may propose again. */
  /**
   * Licence evidence checked and entered by Kiorly operations (the Radiology partner contract carries none). Audited with the old and new values; refused while a decision is
   * pending (the evidence cannot change under a proposal); the person who enters it cannot confirm the approval. It never verifies a centre by itself.
   */
  async recordLicenceEvidence(actor: string, facilityId: string, b: { licenceNo?: unknown; issuer?: unknown; licenceValidUntil?: unknown; radiationLicenceNo?: unknown; radiationLicenceValidUntil?: unknown; documentRef?: unknown; note?: unknown }) {
    const txt = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const day = (v: unknown, name: string) => { if (v === undefined || v === null || v === '') return null; const d = new Date(String(v)); if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v) || Number.isNaN(d.getTime())) throw badRequest('VALIDATION_FAILED', `${name} must be a date (YYYY-MM-DD)`); return d; };
    const licenceNo = txt(b.licenceNo, 64); const until = day(b.licenceValidUntil, 'licenceValidUntil'); const radNo = txt(b.radiationLicenceNo, 64); const radUntil = day(b.radiationLicenceValidUntil, 'radiationLicenceValidUntil');
    const documentRef = txt(b.documentRef, 300); const note = txt(b.note, 300); const issuer = txt(b.issuer, 120);
    if (!licenceNo || !until || issuer.length < 2) throw badRequest('VALIDATION_FAILED', 'licenceNo, issuer and licenceValidUntil are required');
    if (!!radNo !== !!radUntil) throw badRequest('VALIDATION_FAILED', 'radiationLicenceNo and radiationLicenceValidUntil go together');
    if (documentRef.length < 3) throw badRequest('VALIDATION_FAILED', 'documentRef (where the checked document is kept) is required');
    const rec = await this.prisma.imagingFacilityRecord.findUnique({ where: { facilityId } });
    if (!rec) throw notFound('FACILITY_NOT_FOUND', 'No record for this imaging centre');
    if (await this.prisma.imagingFacilityDecisionRequest.findFirst({ where: { facilityId, status: 'PENDING' } })) throw conflict('PROPOSAL_PENDING', 'A decision is pending for this centre: cancel or decide it before changing the evidence');
    const now = new Date();
    const row = await this.prisma.$transaction(async (tx) => {
      const u = await tx.imagingFacilityRecord.update({ where: { facilityId }, data: { licenceNo, licenceValidUntil: until, radiationLicenceNo: radNo || null, radiationLicenceValidUntil: radUntil, licenceSource: 'OPS_ENTRY', licenceIssuer: issuer, licenceEvidenceRef: documentRef, licenceEvidenceBy: actor, licenceEvidenceAt: now } });
      await tx.auditLog.create({ data: { actor, action: 'imaging.licence_evidence_recorded', resource: 'ImagingFacilityRecord', resourceId: facilityId, metadata: {
        before: { licenceNo: rec.licenceNo, issuer: rec.licenceIssuer, licenceValidUntil: rec.licenceValidUntil?.toISOString() ?? null, radiationLicenceNo: rec.radiationLicenceNo, radiationLicenceValidUntil: rec.radiationLicenceValidUntil?.toISOString() ?? null, source: rec.licenceSource },
        after: { licenceNo, issuer, licenceValidUntil: until.toISOString(), radiationLicenceNo: radNo || null, radiationLicenceValidUntil: radUntil?.toISOString() ?? null, source: 'OPS_ENTRY' }, documentRef, note: note || null } } });
      return u;
    });
    return { ...this.opsView(row), licenceSource: row.licenceSource, licenceIssuer: row.licenceIssuer, licenceEvidenceRef: row.licenceEvidenceRef, licenceEvidenceBy: row.licenceEvidenceBy, licenceEvidenceAt: row.licenceEvidenceAt?.toISOString() ?? null };
  }

  async confirm(actor: string, id: string) {
    const r = await this.prisma.imagingFacilityDecisionRequest.findUnique({ where: { id } });
    if (!r) throw notFound('PROPOSAL_NOT_FOUND', 'Proposal not found');
    if (r.status !== 'PENDING') throw conflict('PROPOSAL_NOT_PENDING', `Proposal is ${r.status}`);
    if (r.proposedBy === actor) throw forbidden('SECOND_PERSON_REQUIRED', 'A different operations user must confirm this decision');
    if (['APPROVE', 'REINSTATE'].includes(r.action) && (await this.prisma.imagingFacilityRecord.findUnique({ where: { facilityId: r.facilityId } }))?.licenceEvidenceBy === actor)
      throw forbidden('EVIDENCE_ENTERER_CANNOT_CONFIRM', 'The person who entered the licence evidence cannot confirm the approval');
    const claimed = await this.prisma.imagingFacilityDecisionRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'APPLIED', decidedBy: actor, decidedAt: new Date() } });
    if (!claimed.count) throw conflict('PROPOSAL_NOT_PENDING', 'Proposal was just decided');
    const rec = await this.prisma.imagingFacilityRecord.findUnique({ where: { facilityId: r.facilityId } });
    const refuse = async (code: string) => this.reqView(await this.prisma.imagingFacilityDecisionRequest.update({ where: { id }, data: { status: 'REFUSED', outcome: code } }));
    if (!rec) return refuse('FACILITY_NOT_FOUND');
    const now = new Date(); const state = effectiveVerification(rec, now);
    let next: string | null = null;
    switch (r.action as Action) {
      case 'APPROVE': // evidence complete: facility licence in date, and ionising modalities need a valid radiation licence (otherwise they simply stay unlisted, the centre itself can still be verified for the rest)
        if (!rec.licenceNo || !rec.licenceValidUntil || rec.licenceValidUntil <= now) return refuse('LICENCE_MISSING_OR_EXPIRED');
        if (!['NOT_VERIFIED', 'EXPIRED'].includes(state)) return refuse('ILLEGAL_TRANSITION');
        next = 'VERIFIED'; break;
      case 'REJECT': if (state !== 'NOT_VERIFIED') return refuse('ILLEGAL_TRANSITION'); next = 'NOT_VERIFIED'; break;
      case 'SUSPEND': if (state !== 'VERIFIED') return refuse('ILLEGAL_TRANSITION'); next = 'SUSPENDED'; break;
      case 'REINSTATE': if (state !== 'SUSPENDED') return refuse('ILLEGAL_TRANSITION'); if (!rec.licenceValidUntil || rec.licenceValidUntil <= now) return refuse('LICENCE_MISSING_OR_EXPIRED'); next = 'VERIFIED'; break;
      case 'REVOKE': if (state === 'REVOKED') return refuse('ILLEGAL_TRANSITION'); next = 'REVOKED'; break;
    }
    await this.prisma.$transaction([
      this.prisma.imagingFacilityRecord.update({ where: { facilityId: r.facilityId }, data: { verification: next!, source: 'OPS_REVIEW', verifiedAt: next === 'VERIFIED' ? now : rec.verifiedAt } }),
      this.prisma.auditLog.create({ data: { actor, action: 'imaging.facility_decision_applied', resource: 'ImagingFacilityDecisionRequest', resourceId: id, metadata: { facilityId: r.facilityId, action: r.action, proposedBy: r.proposedBy, state: next } } }),
    ]);
    return this.reqView(await this.prisma.imagingFacilityDecisionRequest.update({ where: { id }, data: { outcome: next } }));
  }
  private reqView(r: { id: string; facilityId: string; action: string; note: string | null; proposedBy: string; status: string; decidedBy: string | null; decidedAt: Date | null; outcome: string | null; createdAt: Date }) {
    return { id: r.id, facilityId: r.facilityId, action: r.action, note: r.note, proposedBy: r.proposedBy, status: r.status, decidedBy: r.decidedBy, decidedAt: r.decidedAt?.toISOString() ?? null, outcome: r.outcome, createdAt: r.createdAt.toISOString() };
  }

  // ───────── patient: search and listing ─────────
  /** Verified centres only, with the modalities they may be listed for. Nothing here calls the centre. */
  async searchFacilities(q: { modality?: string; governorate?: string }) {
    if (q.modality && !isModality(q.modality)) throw badRequest('INVALID_MODALITY', 'unknown modality');
    const rows = await this.prisma.imagingFacilityRecord.findMany({ where: q.governorate ? { governorate: q.governorate } : {}, orderBy: { name: 'asc' }, take: 200 });
    const items = rows.map((r) => ({ r, mods: listableModalities(this.facts(r)) })).filter((x) => x.mods.length && (!q.modality || x.mods.includes(q.modality as Modality)))
      .map(({ r, mods }) => ({ facilityId: r.facilityId, name: r.name, nameAr: r.nameAr, governorate: r.governorate, area: r.area, modalities: mods, verified: true, referralRequired: true }));
    return { items };
  }
  private async verifiedFacility(facilityId: string) {
    const rec = await this.prisma.imagingFacilityRecord.findUnique({ where: { facilityId } });
    if (!rec || !listableModalities(this.facts(rec)).length) throw notFound('FACILITY_NOT_FOUND', 'Imaging centre not found'); // not verified looks exactly like not found
    return { rec, mods: listableModalities(this.facts(rec)) };
  }
  /** Services of a centre, kept only when the framework decision says NEW intake is accepted at every level, and the modality is listable. */
  async services(facilityId: string, modality?: string) {
    const { mods } = await this.verifiedFacility(facilityId);
    const svcs = await this.port_(() => this.port.services(facilityId));
    const items = svcs.filter((s) => mods.includes(s.modality) && (!modality || s.modality === modality) && marketplaceDecision({ flagOn: true, switches: s.switches }).acceptNew)
      .map((s) => ({ serviceId: s.serviceId, facilityId, modality: s.modality, code: s.code, nameEn: s.nameEn, nameAr: s.nameAr ?? null, referralRequired: !selfBookingAllowed(s.modality), selfBooking: selfBookingAllowed(s.modality) }));
    return { items };
  }
  async slots(facilityId: string, serviceId: string, from?: string, to?: string) {
    await this.bookableService(facilityId, serviceId);
    const f = from ? new Date(from) : new Date(); const t = to ? new Date(to) : new Date(f.getTime() + 7 * 86400_000);
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t <= f) throw badRequest('INVALID_RANGE', 'invalid from/to');
    return { facilityId, serviceId, slots: await this.port_(() => this.port.slots(facilityId, serviceId, f.toISOString(), t.toISOString())) };
  }
  private async bookableService(facilityId: string, serviceId: string) {
    const { mods } = await this.verifiedFacility(facilityId);
    const svc = (await this.port_(() => this.port.services(facilityId))).find((s) => s.serviceId === serviceId);
    if (!svc || !mods.includes(svc.modality)) throw notFound('SERVICE_NOT_FOUND', 'Imaging service not found');
    const d = marketplaceDecision({ flagOn: true, switches: svc.switches });
    if (!d.acceptNew) throw forbidden('MARKETPLACE_SWITCH_OFF', 'This service is not accepting marketplace bookings', { reasons: d.reasons });
    return svc;
  }

  // ───────── patient: booking ─────────
  async myReferrals(sub: string) {
    const rows = await this.prisma.imagingReferral.findMany({ where: { sub }, orderBy: { issuedAt: 'desc' }, take: 100 });
    return { items: rows.map((r) => ({ referralId: r.referralId, version: r.version, modality: r.modality, priority: r.priority, status: r.status, validUntil: r.validUntil.toISOString(), issuedAt: r.issuedAt.toISOString(), booked: !!r.bookingId, trustLevel: r.trustLevel })) };
  }

  async book(sub: string, b: { facilityId: string; serviceId: string; slotStartsAt: string; referralId?: string }) {
    const svc = await this.bookableService(b.facilityId, b.serviceId); // flag already enforced by the route guard; verification and the four switches here
    const slotStart = new Date(b.slotStartsAt);
    if (Number.isNaN(slotStart.getTime()) || slotStart <= new Date()) throw badRequest('INVALID_SLOT', 'slotStartsAt must be a future time');
    const root = b.referralId ? referralRoot(b.referralId) : undefined;
    const ref = root ? await this.prisma.imagingReferral.findFirst({ where: { referralId: root, sub }, orderBy: { version: 'desc' } }) : null;
    const refusal = referralRefusal({ modality: svc.modality, sub, referralId: root, referral: ref ? { status: ref.status, modality: ref.modality, sub: ref.sub, validUntil: ref.validUntil, bookingId: ref.bookingId } : null });
    if (refusal) throw (refusal === 'REFERRAL_REQUIRED' ? forbidden : refusal === 'REFERRAL_NOT_FOUND' ? notFound : conflict)(refusal, referralMessage(refusal));
    const slots = await this.port_(() => this.port.slots(b.facilityId, b.serviceId, slotStart.toISOString(), new Date(slotStart.getTime() + 30 * 60_000).toISOString()));
    const slot = slots.find((s) => new Date(s.startsAt).getTime() === slotStart.getTime());
    if (!slot) throw conflict('SLOT_UNAVAILABLE', 'That time is no longer available');
    const r = ref!;
    const id = newId('kx_ib');
    const claim = await this.prisma.imagingReferral.updateMany({ where: { id: r.id, status: 'ISSUED', bookingId: null }, data: { bookingId: id } }); // one booking per referral version, even under a race
    if (!claim.count) throw conflict('REFERRAL_ALREADY_BOOKED', referralMessage('REFERRAL_ALREADY_BOOKED'));
    try {
      const env = r.issuedEnvelopeEnc ? (JSON.parse(decryptField(r.issuedEnvelopeEnc)) as Record<string, any>) : null;
      const consentToken = typeof env?.data?.consentToken === 'string' ? env.data.consentToken : undefined;
      const out = await this.port_(() => this.port.book({ sourceRef: id, facilityId: b.facilityId, serviceId: b.serviceId, slotStartsAt: slot.startsAt, patient: { externalId: sub }, referral: { referralId: referralRoot(r.referralId), version: r.version, digestSha256: r.digestSha256, ...(consentToken ? { consentToken } : {}) }, ...(env ? { referralEnvelope: env } : {}) }));
      const row = await this.prisma.imagingBooking.create({ data: { id, sub, facilityId: b.facilityId, serviceId: b.serviceId, modality: svc.modality, referralId: r.referralId, referralVersion: r.version, slotStartsAt: new Date(slot.startsAt), slotEndsAt: new Date(slot.endsAt), status: 'CONFIRMED', partnerRef: out.bookingRef, switches: svc.switches as object } });
      await this.prisma.auditLog.create({ data: { actor: sub, action: 'imaging.booking_created', resource: 'ImagingBooking', resourceId: id, metadata: { facilityId: b.facilityId, modality: svc.modality, referralId: r.referralId } } });
      return this.view(row);
    } catch (e) {
      await this.prisma.imagingReferral.updateMany({ where: { id: r.id, bookingId: id }, data: { bookingId: null } }); // nothing reached the centre: the referral is free again
      throw e;
    }
  }

  async list(sub: string) { return (await this.prisma.imagingBooking.findMany({ where: { sub }, orderBy: { createdAt: 'desc' }, take: 100 })).map((b) => this.view(b)); }
  async get(sub: string, id: string) { const b = await this.prisma.imagingBooking.findFirst({ where: { id, sub } }); if (!b) throw notFound('BOOKING_NOT_FOUND', 'Booking not found'); return this.view(b); }
  async cancel(sub: string, id: string, reason = 'PATIENT_REQUEST') {
    const b = await this.prisma.imagingBooking.findFirst({ where: { id, sub } });
    if (!b) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    if (b.status === 'CANCELLED') return this.view(b);
    if (FINAL.has(b.status)) throw conflict('BOOKING_NOT_CANCELLABLE', `Booking is ${b.status}`);
    await this.port_(() => this.port.cancel(b.id));
    return this.view(await this.releaseAndCancel(b.id, reason));
  }
  private async releaseAndCancel(id: string, reason: string) {
    const [row] = await this.prisma.$transaction([
      this.prisma.imagingBooking.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason } }),
      this.prisma.imagingReferral.updateMany({ where: { bookingId: id, status: 'ISSUED' }, data: { bookingId: null } }),
    ]);
    return row;
  }
  private view(b: { id: string; facilityId: string; serviceId: string; modality: string; referralId: string; referralVersion: number; slotStartsAt: Date; slotEndsAt: Date; status: string; cancelReason: string | null; reportId: string | null; createdAt: Date }) {
    return { id: b.id, status: b.status, facilityId: b.facilityId, serviceId: b.serviceId, modality: b.modality, referralId: b.referralId, referralVersion: b.referralVersion, slotStartsAt: b.slotStartsAt.toISOString(), slotEndsAt: b.slotEndsAt.toISOString(), cancelReason: b.cancelReason, reportReleased: !!b.reportId, createdAt: b.createdAt.toISOString() };
  }
  async opsBookings(status?: string) { return (await this.prisma.imagingBooking.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 200 })).map((b) => ({ ...this.view(b), sub: undefined })); }

  // ───────── patient results: a read-through proxy of the centre's released reports (nothing is stored here) ─────────
  /** Centres this patient has a (non-cancelled) booking at. A report is reachable only through such a centre: no booking, no proxy. */
  private async myCentres(sub: string): Promise<Map<string, string>> {
    const rows = await this.prisma.imagingBooking.findMany({ where: { sub, status: { not: 'CANCELLED' } }, select: { facilityId: true }, distinct: ['facilityId'], take: 50 });
    const recs = await this.prisma.imagingFacilityRecord.findMany({ where: { facilityId: { in: rows.map((r) => r.facilityId) } }, select: { facilityId: true, name: true } });
    return new Map(rows.map((r) => [r.facilityId, recs.find((x) => x.facilityId === r.facilityId)?.name ?? r.facilityId]));
  }
  private async centreOf(sub: string, facilityId: string) {
    const name = (await this.myCentres(sub)).get(facilityId);
    if (!name) throw notFound('REPORT_NOT_FOUND', 'Report not found');
    return name;
  }
  private async resultCall<T>(sub: string, action: string, facilityId: string, reportId: string, fn: () => Promise<T>): Promise<T> {
    try { const out = await this.port_(fn); await this.audit_(sub, action, facilityId, reportId); return out; } catch (e) {
      if (e instanceof ApiError && e.code === 'REPORT_NOT_FOUND') throw notFound('REPORT_NOT_FOUND', 'Report not found');
      throw e;
    }
  }
  private audit_(sub: string, action: string, facilityId: string, reportId: string) { return this.prisma.auditLog.create({ data: { actor: sub, action, resource: 'ImagingReport', resourceId: reportId, metadata: { facilityId } } }); } // ids only, never report content

  /** Released reports across the patient's centres. One unreachable centre does not hide the others: it is listed in `unavailable`. */
  async myReports(sub: string) {
    const centres = await this.myCentres(sub);
    const items: Array<{ facilityId: string; facilityName: string; reportId: string; versionNo: number; state: string; accession: string; modality: string; signedAt: string | null }> = [];
    const unavailable: string[] = [];
    for (const [facilityId, facilityName] of centres) {
      try { for (const r of await this.port.patientReports(facilityId, { externalId: sub })) items.push({ facilityId, facilityName, ...r }); } catch (e) { if (e instanceof ImagingPortError) unavailable.push(facilityId); else throw e; }
    }
    items.sort((a, b) => String(b.signedAt ?? '').localeCompare(String(a.signedAt ?? '')));
    return { items, unavailable };
  }
  async myReport(sub: string, facilityId: string, reportId: string) {
    const facilityName = await this.centreOf(sub, facilityId);
    const out = await this.resultCall(sub, 'imaging.report_read', facilityId, reportId, () => this.port.patientReport(facilityId, { externalId: sub }, reportId));
    return { facilityId, facilityName, reportId, document: out.document, imagesAvailable: out.imagesAvailable };
  }
  async myReportImages(sub: string, facilityId: string, reportId: string) {
    await this.centreOf(sub, facilityId);
    try {
      const out = await this.resultCall(sub, 'imaging.report_images_requested', facilityId, reportId, () => this.port.patientReportImages(facilityId, { externalId: sub }, reportId));
      if (!/^https:\/\//i.test(out.viewerUrl)) throw unprocessable('IMAGES_UNAVAILABLE', 'The centre returned no secure viewer link'); // never hand the app a non-https link
      return { viewerUrl: out.viewerUrl, expiresInSeconds: out.expiresInSeconds, forReviewOnly: true };
    } catch (e) {
      if (e instanceof ApiError && e.code === 'IMAGES_NOT_OFFERED') throw conflict('IMAGES_NOT_OFFERED', 'This centre does not offer images in the app');
      throw e;
    }
  }
  async shareMyReport(sub: string, facilityId: string, reportId: string, b: { audience?: string; expiresInHours?: number }) {
    await this.centreOf(sub, facilityId);
    const audience = b.audience === 'REFERRER' || b.audience === 'THIRD_PARTY' ? b.audience : null;
    if (!audience) throw badRequest('INVALID_AUDIENCE', 'audience must be REFERRER or THIRD_PARTY');
    const hours = b.expiresInHours ?? 72;
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw badRequest('INVALID_EXPIRY', 'expiresInHours must be 1 to 168');
    const out = await this.resultCall(sub, 'imaging.report_shared', facilityId, reportId, () => this.port.patientReportShare(facilityId, { externalId: sub }, reportId, { audience, expiresInHours: hours }));
    return { shareId: out.shareId, url: out.url, expiresAt: out.expiresAt, audience };
  }

  // ───────── contracts 1.19.0 events (webhook intake) ─────────
  private async linkFor(patientRef: string, clinicId: string) {
    const links = await this.prisma.kiorlyPatientLink.findMany({ where: { kiorlyPatientId: patientRef, clinicId, status: 'LINKED' } });
    return links.length === 1 ? links[0]! : null; // none or ambiguous: not stored (fail closed)
  }
  /** RadiologyReferralIssued | Cancelled | Superseded from the issuing Clinic. Stored for a LINKED patient only, and only while the capability is on (nothing is stored while launch-locked). */
  /** G-P0-02: the Clinic withdrew RECORD_SHARE_RADIOLOGY_REFERRALS: every live referral of that patient from that organisation is cancelled exactly as a Clinic cancellation would (the centre is told, an open booking is cancelled). */
  async onClinicConsentRevoked(patientId: string, clinics: string[], consentId: string): Promise<Outcome> {
    if (!patientId || !clinics.length) return 'IGNORED';
    const subs = [...new Set((await this.prisma.kiorlyPatientLink.findMany({ where: { kiorlyPatientId: patientId, clinicId: { in: clinics } } })).map((l) => l.sub))];
    if (!subs.length) return 'UNMAPPED_PATIENT';
    const live = await this.prisma.imagingReferral.findMany({ where: { sub: { in: subs }, clinicId: { in: clinics }, status: 'ISSUED' } });
    let applied = 0;
    for (const r of live) {
      const o = await this.onReferralEvent('RadiologyReferralCancelled', { eventId: `consent:${consentId}:${r.referralId}:v${r.version}`, type: 'RadiologyReferralCancelled', data: { referralId: r.referralId, clinicId: r.clinicId, patientRef: patientId, version: r.version, reasonCode: 'PATIENT_REQUEST', cancelledAt: new Date().toISOString() } }, 'CONSENT_WITHDRAWN');
      if (o === 'APPLIED') applied++;
    }
    return applied ? 'APPLIED' : 'IGNORED';
  }

  async onReferralEvent(type: 'RadiologyReferralIssued' | 'RadiologyReferralCancelled' | 'RadiologyReferralSuperseded', e: { eventId?: string; data?: Record<string, any> } & Record<string, any>, localReason?: string): Promise<Outcome> {
    const d = e.data ?? {};
    if (typeof d.referralId !== 'string' || !Number.isInteger(d.version) || typeof d.clinicId !== 'string' || typeof d.patientRef !== 'string') return 'IGNORED';
    const root = referralRoot(d.referralId);
    if (type === 'RadiologyReferralIssued') {
      const validUntil = new Date(d.validUntil); const issuedAt = new Date(d.issuedAt);
      if (!isModality(d.modality) || !/^[a-f0-9]{64}$/.test(String(d.digestSha256)) || d.trustLevel !== 'PLATFORM_ATTESTED' || Number.isNaN(validUntil.getTime()) || Number.isNaN(issuedAt.getTime())) return 'IGNORED';
      const link = await this.linkFor(d.patientRef, d.clinicId);
      if (!link) return 'UNMAPPED_PATIENT';
      if (!(await this.flags.isEnabled(IMAGING_FLAG, { market: await this.market(link.sub) }))) return 'IGNORED';
      if (await this.prisma.imagingReferral.findUnique({ where: { referralId_version: { referralId: root, version: d.version } } })) return 'IGNORED';
      await this.prisma.$transaction([
        this.prisma.imagingReferral.updateMany({ where: { referralId: root, version: { lt: d.version }, status: 'ISSUED', clinicId: d.clinicId }, data: { status: 'SUPERSEDED', supersededBy: `${root}:v${d.version}`, issuedEnvelopeEnc: null } }),
        this.prisma.imagingReferral.create({ data: { id: newId('kx_irf'), referralId: root, version: d.version, sub: link.sub, clinicId: d.clinicId, modality: d.modality, priority: ['ROUTINE', 'URGENT', 'STAT'].includes(d.priority) ? d.priority : 'ROUTINE', digestSha256: d.digestSha256, trustLevel: 'PLATFORM_ATTESTED', validUntil, issuedAt, issuedEnvelopeEnc: encryptField(JSON.stringify(e)) } }),
      ]);
      await this.engagement.notify(link.sub, { kind: 'IMAGING_REFERRAL_RECEIVED', dedupeKey: `IMAGING_REFERRAL_RECEIVED:${root}:${d.version}` }).catch((err) => this.log.warn(`notify failed: ${(err as Error).message}`));
      return 'APPLIED';
    }
    const rows = await this.prisma.imagingReferral.findMany({ where: { referralId: root, clinicId: d.clinicId, version: { lte: d.version } } }); // the issuing clinic only
    if (!rows.length) return 'IGNORED';
    const live = rows.filter((r) => r.status === 'ISSUED');
    const reason = localReason ?? (type === 'RadiologyReferralCancelled' ? (CANCEL_REASONS.includes(d.reasonCode) ? d.reasonCode : 'OTHER') : 'REFERRAL_SUPERSEDED'); // the centre gets the contract code; Kiorly records why
    if (type === 'RadiologyReferralCancelled') await this.prisma.imagingReferral.updateMany({ where: { id: { in: live.map((r) => r.id) } }, data: { status: 'CANCELLED', cancelReason: reason, issuedEnvelopeEnc: null } });
    else await this.prisma.imagingReferral.updateMany({ where: { id: { in: live.map((r) => r.id) } }, data: { status: 'SUPERSEDED', supersededBy: typeof d.supersededBy === 'string' ? d.supersededBy : null, issuedEnvelopeEnc: null } });
    // an unfinished booking made on a withdrawn or replaced referral cannot stand: the centre is told, the booking is cancelled, the patient books again against the current referral
    for (const r of live) {
      if (!r.bookingId) continue;
      const b = await this.prisma.imagingBooking.findUnique({ where: { id: r.bookingId } });
      if (!b || FINAL.has(b.status)) continue;
      try { await this.port.relayReferralEvent({ ...e, eventId: `${e.eventId ?? type}:${b.id}`, type, aggregateType: 'RadiologyReferral', aggregateId: root, target: 'RADIOLOGY', data: { ...d, referralId: root } }, { facilityId: b.facilityId }); /* the received envelope (all contract fields), one event id per booking */ await this.port.cancel(b.id); } catch (err) { if (err instanceof ImagingPortError && err.transient) throw err; this.log.warn(`centre refused ${type} for ${b.id}: ${(err as Error).message}`); }
      await this.prisma.imagingBooking.update({ where: { id: b.id }, data: { status: 'CANCELLED', cancelReason: reason } });
      await this.engagement.notify(b.sub, { kind: 'IMAGING_BOOKING_CANCELLED', dedupeKey: `IMAGING_BOOKING_CANCELLED:${b.id}` }).catch((err) => this.log.warn(`notify failed: ${(err as Error).message}`));
    }
    return 'APPLIED';
  }

  /** RadiologyReportReleased (radiology to Kiorly): ids and the sealed content hash only, never report text. Matches only when the patient has exactly one open booking (fail closed, no guessing). */
  async onReportReleased(e: { data?: Record<string, any> } & Record<string, any>, registrationId: string | null = null): Promise<'APPLIED' | 'IGNORED' | 'UNKNOWN_BOOKING'> {
    const d = e.data ?? {};
    if (typeof d.reportId !== 'string' || typeof d.patientRef !== 'string' || typeof d.contentHash !== 'string') return 'IGNORED';
    let open = await this.prisma.imagingBooking.findMany({ where: { sub: d.patientRef, status: 'CONFIRMED' } });
    if (!open.length) open = await this.bookingsOfPseudonym(d.patientRef, registrationId); // a real centre names the patient by the per-centre pseudonym (G-XP-01)
    if (d.bookingRef || d.sourceRef) open = open.filter((b) => b.id === (d.sourceRef ?? b.id)); // when the centre echoes the Kiorly booking id, it decides
    if (open.length !== 1) return 'UNKNOWN_BOOKING';
    await this.prisma.imagingBooking.update({ where: { id: open[0]!.id }, data: { status: 'REPORT_RELEASED', reportId: d.reportId, reportHash: createHash('sha256').update(d.contentHash).digest('hex').slice(0, 64) } });
    await this.engagement.notify(open[0]!.sub, { kind: 'IMAGING_REPORT_RELEASED', dedupeKey: `IMAGING_REPORT_RELEASED:${d.reportId}` }).catch((err) => this.log.warn(`notify failed: ${(err as Error).message}`));
    await this.prisma.auditLog.create({ data: { actor: 'radiology', action: 'imaging.report_released', resource: 'ImagingBooking', resourceId: open[0]!.id, metadata: { reportId: d.reportId, registrationId } } });
    return 'APPLIED';
  }
  // ───────── G-XP-01 2c-A: facility -> Radiology registration links (ops, audited) ─────────
  async radiologyRegistrations() {
    return (await this.marketOwned.partnerRegistration.findMany({ where: { kind: 'RADIOLOGY' }, orderBy: { name: 'asc' } })).map((r) => ({ id: r.id, name: r.name, active: r.active, baseUrl: r.baseUrl }));
  }
  async radiologyLinks() {
    const links = await this.prisma.imagingFacilityLink.findMany({ orderBy: { facilityId: 'asc' } });
    const regs = new Map((await this.marketOwned.partnerRegistration.findMany({ where: { id: { in: [...new Set(links.map((l) => l.registrationId))] } } })).map((r) => [r.id, r]));
    const recs = new Map((await this.prisma.imagingFacilityRecord.findMany({ where: { facilityId: { in: links.map((l) => l.facilityId) } } })).map((r) => [r.facilityId, r]));
    return links.map((l) => ({ facilityId: l.facilityId, facilityName: recs.get(l.facilityId)?.name ?? null, registrationId: l.registrationId, registrationName: regs.get(l.registrationId)?.name ?? null, registrationActive: regs.get(l.registrationId)?.active ?? false, radiologyOrgId: l.radiologyOrgId, linkedBy: l.linkedBy, note: l.note, updatedAt: l.updatedAt.toISOString() }));
  }
  async radiologyCandidates(registrationId: string) {
    try { return await this.http.candidates(registrationId); }
    catch (e) { if (e instanceof ImagingPortError && e.code === 'REGISTRATION_NOT_FOUND') throw notFound('REGISTRATION_NOT_FOUND', 'No active Radiology registration with that id'); return this.port_(async () => { throw e; }); }
  }
  /** Links a facility to the Radiology registration that runs it, once; a different registration or organisation later is a RE-LINK that needs relink=true and a note. Audited with before and after ids. */
  async linkFacility(actor: string, facilityId: string, b: { registrationId?: unknown; radiologyOrgId?: unknown; note?: unknown; relink?: unknown }) {
    const regId = typeof b.registrationId === 'string' ? b.registrationId : '';
    const orgId = typeof b.radiologyOrgId === 'string' ? b.radiologyOrgId.trim() : '';
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 300) : '';
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(facilityId) || !orgId || orgId.length > 128) throw badRequest('VALIDATION_FAILED', 'facilityId and radiologyOrgId are required');
    const reg = await this.marketOwned.partnerRegistration.findUnique({ where: { id: regId } });
    if (!reg || reg.kind !== 'RADIOLOGY' || !reg.active) throw notFound('REGISTRATION_NOT_FOUND', 'No active Radiology registration with that id');
    const prev = await this.prisma.imagingFacilityLink.findUnique({ where: { facilityId } });
    if (prev && prev.registrationId === regId && prev.radiologyOrgId === orgId) return { ...prev, unchanged: true };
    if (prev && (b.relink !== true || note.length < 3)) throw conflict('LINK_EXISTS', 'This facility is already linked: a re-link needs relink=true and a note', { registrationId: prev.registrationId });
    const row = await this.prisma.imagingFacilityLink.upsert({ where: { facilityId }, create: { facilityId, registrationId: regId, radiologyOrgId: orgId, linkedBy: actor, note: note || null }, update: { registrationId: regId, radiologyOrgId: orgId, linkedBy: actor, note: note || null } });
    await this.prisma.auditLog.create({ data: { actor, action: prev ? 'imaging.facility_relinked' : 'imaging.facility_linked', resource: 'ImagingFacilityLink', resourceId: facilityId, metadata: { registrationId: regId, radiologyOrgId: orgId, ...(prev ? { previousRegistrationId: prev.registrationId, previousOrgId: prev.radiologyOrgId } : {}), note: note || null } } });
    return { ...row, unchanged: false };
  }

  /** G-XP-01: open bookings whose per-centre pseudonym kiorlyPatientRef(sub, null, partner registration id, "RADIOLOGY") equals the one the centre sent; only facilities linked to the sending registration. */
  private async bookingsOfPseudonym(ref: string, registrationId: string | null) {
    if (!/^kxpr_[A-Za-z0-9_-]{8,64}$/.test(ref)) return [];
    const links = await this.prisma.imagingFacilityLink.findMany({ where: registrationId ? { registrationId } : {} });
    if (!links.length) return [];
    const byFacility = new Map(links.map((l) => [l.facilityId, l.registrationId])); // the pseudonym key is the registration (as the Passport redeem), never the Radiology org id
    const open = await this.prisma.imagingBooking.findMany({ where: { status: 'CONFIRMED', facilityId: { in: [...byFacility.keys()] } } });
    return open.filter((b) => kiorlyPatientRef(b.sub, null, byFacility.get(b.facilityId)!, 'RADIOLOGY') === ref);
  }
  /** RadiologyCriticalFindingEscalated: the escalation chain lives in the radiology product and the ordering clinician; Kiorly only keeps the audit fact (ids and level, no clinical content). */
  async onCriticalEscalated(e: { data?: Record<string, any> } & Record<string, any>, registrationId: string | null = null): Promise<'APPLIED' | 'IGNORED'> {
    const d = e.data ?? {};
    if (typeof d.findingId !== 'string' || typeof d.reportId !== 'string') return 'IGNORED';
    await this.prisma.auditLog.create({ data: { actor: 'radiology', action: 'imaging.critical_escalated', resource: 'RadiologyReport', resourceId: d.reportId, metadata: { findingId: d.findingId, toLevel: d.toLevel ?? null, registrationId } } });
    return 'APPLIED';
  }
}
const referralMessage = (c: string) => ({
  REFERRAL_REQUIRED: 'This examination needs a doctor\'s referral', REFERRAL_NOT_FOUND: 'Referral not found', REFERRAL_NOT_ISSUED: 'This referral was cancelled or replaced',
  REFERRAL_EXPIRED: 'This referral has expired', REFERRAL_MODALITY_MISMATCH: 'This referral is for a different type of examination', REFERRAL_ALREADY_BOOKED: 'This referral already has a booking',
} as Record<string, string>)[c] ?? c;
