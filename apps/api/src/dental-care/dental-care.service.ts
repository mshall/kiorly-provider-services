import { Inject, Injectable, Logger } from '@nestjs/common';
import { ApiError, badRequest, notFound, unavailable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { DENTAL_CARE_PORT, DentalCarePort, DentalHome, DentalPaymentStart, DentalPortError } from './dental-care.port';

export interface DentalHomeResult { id: string; linkId: string; clinic: { id: string; name: string }; plans: DentalHome['plans']; appointments: DentalHome['appointments']; recalls: DentalHome['recalls']; unavailable?: boolean }
/**
 * "My dental care" in the patient app (launch-locked `dental.patient_app`, counsel sign-off needed). The patient links their Kiorly account to their clinic record with a one-time code the clinic gives them.
 * Kiorly keeps only the link (clinic and patient references); every plan, visit and recall is read live from the clinic through the port and never stored here.
 * One clinic being down never hides the others. Revoking a link is always allowed, even with the flag off.
 */
@Injectable()
export class DentalCareService {
  private readonly log = new Logger('dental-care');
  constructor(private readonly prisma: PrismaService, @Inject(DENTAL_CARE_PORT) private readonly port: DentalCarePort) {}
  private err(e: unknown): never {
    if (e instanceof DentalPortError) {
      if (e.transient) throw unavailable('DENTAL_UNAVAILABLE', 'The clinic could not be reached; try again', { retryable: true });
      if (e.code === 'LINK_CODE_INVALID') throw badRequest('LINK_CODE_INVALID', 'The code is wrong, expired or already used');
      if (e.code === 'NOT_LINKED') throw notFound('LINK_NOT_ACTIVE', 'This link is no longer active');
      throw badRequest('DENTAL_REFUSED', e.message);
    }
    throw e;
  }
  async link(sub: string, b: { orgRef: string; code: string }, key: string) {
    const orgRef = b.orgRef.trim(), code = b.code.trim();
    if (!/^[A-Za-z0-9_.:~-]{1,80}$/.test(orgRef) || !/^[A-Za-z0-9-]{4,20}$/.test(code)) throw badRequest('LINK_CODE_INVALID', 'Check the clinic and the code');
    const r = await this.port.redeem(orgRef, code, sub, key).catch((e) => this.err(e));
    const id = newId('kx_dl_');
    const row = await this.prisma.dentalLink.upsert({ where: { sub_orgRef_patientRef: { sub, orgRef, patientRef: r.patientRef } }, create: { id, sub, orgRef, patientRef: r.patientRef, clinicName: r.clinicName }, update: { revokedAt: null, clinicName: r.clinicName } });
    return { id: row.id, clinicName: row.clinicName, orgRef };
  }
  links(sub: string) { return this.prisma.dentalLink.findMany({ where: { sub, revokedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true, orgRef: true, clinicName: true, createdAt: true } }); }
  async home(sub: string): Promise<{ items: DentalHomeResult[] }> {
    const ls = await this.prisma.dentalLink.findMany({ where: { sub, revokedAt: null }, orderBy: { createdAt: 'asc' } });
    const items = await Promise.all(ls.map(async (l): Promise<DentalHomeResult> => {
      try { const h = await this.port.home(l.orgRef, l.patientRef, sub); return { id: l.id, linkId: l.id, ...h }; }
      catch (e) { this.log.warn(`home ${l.id}: ${(e as Error).message}`); return { id: l.id, linkId: l.id, clinic: { id: l.orgRef, name: l.clinicName }, plans: [], appointments: [], recalls: [], unavailable: true }; }
    }));
    return { items };
  }
  private async mine(sub: string, linkId: string) { const l = await this.prisma.dentalLink.findFirst({ where: { id: linkId, sub, revokedAt: null } }); if (!l) throw notFound('LINK_NOT_ACTIVE', 'This link is no longer active'); return l; }
  async requestAppointment(sub: string, linkId: string, note: string | undefined, key: string) {
    const l = await this.mine(sub, linkId);
    const r = await this.port.requestAppointment(l.orgRef, l.patientRef, sub, note?.slice(0, 200), key).catch((e) => this.err(e)); return { id: `${l.id}:request`, duplicate: r.duplicate };
  }
  async revoke(sub: string, linkId: string, key: string) {
    const l = await this.mine(sub, linkId);
    await this.prisma.dentalLink.update({ where: { id: l.id }, data: { revokedAt: new Date() } });
    // Best effort: the clinic is told so it can drop its side. If it is unreachable the patient's choice still stands here (nothing is read through a revoked link).
    await this.port.revoke(l.orgRef, l.patientRef, sub, key).catch((e) => this.log.warn(`revoke ${l.id} not delivered: ${(e as Error).message}`));
    return { id: l.id, revoked: true };
  }

  // ───────────── WS5: Kiorly Pay on the clinic's invoices, through the patient's own link (Dental's shapes passed through) ─────────────
  /** Dental's answer codes reach the app with their status (FEATURE_DISABLED with its key, METHOD_NOT_ALLOWED, AMOUNT_NOT_PAYABLE...); an unreachable clinic is 503 DENTAL_UNAVAILABLE. */
  private payErr(e: unknown): never {
    if (e instanceof DentalPortError && !e.transient && e.status && e.status >= 400 && e.status < 500 && e.code !== 'NOT_LINKED') throw new ApiError(e.status, e.code, e.message, e.details);
    return this.err(e);
  }
  async invoices(sub: string, linkId: string) { const l = await this.mine(sub, linkId); return this.port.invoices(l.orgRef, l.patientRef, sub).catch((e) => this.payErr(e)); }
  async startPayment(sub: string, linkId: string, invoiceId: string, b: DentalPaymentStart, key: string) {
    if (!/^[A-Za-z0-9_.:~-]{1,80}$/.test(invoiceId)) throw notFound('INVOICE_NOT_FOUND', 'Unknown invoice');
    const l = await this.mine(sub, linkId);
    return this.port.startPayment(l.orgRef, l.patientRef, sub, invoiceId, b, `${l.id}:${key}`).catch((e) => this.payErr(e));
  }
  async payments(sub: string, linkId: string) { const l = await this.mine(sub, linkId); return this.port.payments(l.orgRef, l.patientRef, sub).catch((e) => this.payErr(e)); }
  async payment(sub: string, linkId: string, intentId: string) {
    if (!/^[A-Za-z0-9_.:~-]{1,120}$/.test(intentId)) throw notFound('PAYMENT_NOT_FOUND', 'Unknown payment');
    const l = await this.mine(sub, linkId); return this.port.payment(l.orgRef, l.patientRef, sub, intentId).catch((e) => this.payErr(e));
  }
  async refunds(sub: string, linkId: string) { const l = await this.mine(sub, linkId); return this.port.refunds(l.orgRef, l.patientRef, sub).catch((e) => this.payErr(e)); }
}
