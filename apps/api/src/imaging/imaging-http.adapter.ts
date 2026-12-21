import { Injectable, Logger, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { kiorlyPatientRef } from '@kiorly/platform/passport/passport-public';
import { ImagingBookRequest, ImagingFacilityFacts, ImagingPort, ImagingPortError, ImagingServiceFacts, type PortReportDocument, type PortReportSummary } from './imaging.port';
import { PassportServiceTokens, ServiceTokenError } from '@kiorly/platform/passport/passport-public';

export const RADIOLOGY_RESOURCE = 'urn:kiorly:radiology';
/** Scopes per operation, contracts 1.36.0 openapi/kiorly-radiology-partner.v1 (read and book since 1.35.0; inbox and reports added in 1.36.0). */
const S = { read: 'radiology.partner.read', write: 'radiology.partner.book', status: 'radiology.partner.read', inbox: 'radiology.partner.inbox', reports: 'radiology.partner.reports' } as const;
const P = '/partner/v1';
/** Contract error codes that mean the same as a code the Kiorly service already uses. Anything else passes through as the centre sent it. */
const SAME: Record<string, string> = { SLOT_UNAVAILABLE: 'SLOT_TAKEN', MARKETPLACE_CLOSED: 'MARKETPLACE_SWITCH_OFF' };
type Facility = { facilityId: string; organizationId: string; name: string; nameAr?: string; timezone?: string; modalities: string[]; licenceNo?: string; licenceValidUntil?: string; radiationLicenceNo?: string; radiationLicenceValidUntil?: string };
/** The contract (1.36.0) carries no licence evidence; licence fields are used only if a centre ever sends them, and sync never blanks what it does not send. */
const facts = (f: Facility): ImagingFacilityFacts => ({ facilityId: f.facilityId, name: f.name, ...(f.nameAr ? { nameAr: f.nameAr } : {}), modalities: f.modalities as ImagingFacilityFacts['modalities'],
  ...(f.licenceNo ? { licenceNo: f.licenceNo } : {}), ...(f.licenceValidUntil ? { licenceValidUntil: f.licenceValidUntil } : {}), ...(f.radiationLicenceNo ? { radiationLicenceNo: f.radiationLicenceNo } : {}), ...(f.radiationLicenceValidUntil ? { radiationLicenceValidUntil: f.radiationLicenceValidUntil } : {}) });

/**
 * G-XP-01: the real Kiorly Radiology adapter (contracts 1.36.0 openapi/kiorly-radiology-partner.v1, paths /partner/v1 on the registration's baseUrl), behind
 * KX_IMAGING_HTTP_ENABLED. Every call goes to the centre a facility is LINKED to (ImagingFacilityLink, set by ops) with a Passport service token scoped
 * to the operation. The patient travels only as the per-centre pseudonym kiorlyPatientRef(sub, dependantId, partner registration id, "RADIOLOGY"). Errors: 5xx,
 * network and token outages are transient (the patient sees "try again"); 4xx map to the closed codes the service already knows.
 */
@Injectable()
export class HttpImagingAdapter implements ImagingPort {
  private readonly log = new Logger('imaging-http');
  constructor(private readonly prisma: PrismaService, private readonly partners: PartnerRegistry, private readonly tokens: PassportServiceTokens, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  private async linkOf(facilityId: string) {
    const link = await this.prisma.imagingFacilityLink.findUnique({ where: { facilityId } });
    if (!link) throw new ImagingPortError('FACILITY_NOT_LINKED');
    const reg = await this.marketOwned.partnerRegistration.findUnique({ where: { id: link.registrationId } });
    if (!reg || reg.kind !== 'RADIOLOGY' || !reg.active || !reg.baseUrl) throw new ImagingPortError('FACILITY_NOT_LINKED');
    return { link, base: reg.baseUrl.replace(/\/$/, '') };
  }
  /**
   * The per-centre pseudonym. Keyed by the Kiorly PARTNER REGISTRATION id of the centre, exactly like the Passport redeem at the centre (passport-redeem.service:
   * kiorlyPatientRef(sub, dependant, partner orgRef = registration id, 'RADIOLOGY')), which is the value the centre stores as the patient's Kiorly reference.
   * The Radiology organisation id is only the routing value of the relay; it is never a pseudonym input (close-e2e xp-05, 3 Dec 2026: PATIENT_NOT_LINKED).
   */
  pseudonym(sub: string, registrationId: string, dependantId: string | null = null) { return kiorlyPatientRef(sub, dependantId, registrationId, 'RADIOLOGY'); }

  private async call<T>(base: string, scope: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, codes: Record<number, string> = {}): Promise<{ status: number; json: T }> {
    let token: string;
    try { token = await this.tokens.token(RADIOLOGY_RESOURCE, [scope]); } catch (e) { throw new ImagingPortError(e instanceof ServiceTokenError && e.code === 'NOT_CONFIGURED' ? 'SERVICE_IDENTITY_NOT_CONFIGURED' : 'CENTRE_UNREACHABLE', !(e instanceof ServiceTokenError && e.code === 'NOT_CONFIGURED')); }
    let res: Response;
    try { res = await fetch(`${base}${path}`, { method, signal: AbortSignal.timeout(8000), headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined }); }
    catch { throw new ImagingPortError('CENTRE_UNREACHABLE', true); }
    const text = await res.text(); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.status >= 500 || res.status === 429) throw new ImagingPortError('CENTRE_UNREACHABLE', true);
    if (res.status === 401) { this.tokens.reset(); throw new ImagingPortError('CENTRE_UNREACHABLE', true); } // a rotated key or an expired token: fetch a new one next time
    if (res.status >= 400) {
      if (json?.code === 'PARTNER_API_NOT_CONFIGURED') throw new ImagingPortError('CENTRE_UNREACHABLE', true);
      const code = typeof json?.code === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(json.code) ? json.code : (codes[res.status] ?? 'CENTRE_REFUSED');
      throw new ImagingPortError(SAME[code] ?? code);
    }
    return { status: res.status, json: json as T };
  }

  async facilities(): Promise<ImagingFacilityFacts[]> {
    const links = await this.prisma.imagingFacilityLink.findMany();
    const out: ImagingFacilityFacts[] = [];
    for (const regId of [...new Set(links.map((l) => l.registrationId))]) {
      const reg = await this.marketOwned.partnerRegistration.findUnique({ where: { id: regId } });
      if (!reg?.active || reg.kind !== 'RADIOLOGY' || !reg.baseUrl) continue;
      const mine = new Set(links.filter((l) => l.registrationId === regId).map((l) => l.facilityId));
      try {
        const r = await this.call<Facility[]>(reg.baseUrl.replace(/\/$/, ''), S.read, 'GET', `${P}/facilities`);
        for (const f of r.json ?? []) if (mine.has(f.facilityId)) out.push(facts(f)); // only facilities ops linked to this registration
      } catch (e) { this.log.warn(`facilities of ${regId}: ${(e as Error).message}`); }
    }
    return out;
  }
  async services(facilityId: string): Promise<ImagingServiceFacts[]> {
    const { base } = await this.linkOf(facilityId);
    return (await this.call<ImagingServiceFacts[]>(base, S.read, 'GET', `${P}/facilities/${encodeURIComponent(facilityId)}/services`, undefined, {}, { 404: 'SERVICE_NOT_FOUND' })).json ?? [];
  }
  async slots(facilityId: string, serviceId: string, from: string, to: string) {
    const { base } = await this.linkOf(facilityId);
    return (await this.call<{ startsAt: string; endsAt: string }[]>(base, S.read, 'GET', `${P}/facilities/${encodeURIComponent(facilityId)}/slots?${new URLSearchParams({ serviceId, from, to })}`, undefined, {}, { 404: 'SERVICE_NOT_FOUND' })).json ?? [];
  }
  async book(req: ImagingBookRequest) {
    const { link, base } = await this.linkOf(req.facilityId);
    // the centre books only against a referral it received through its inbox, with the patient's consent token from that referral
    if (!req.referral.consentToken || !req.referralEnvelope) throw new ImagingPortError('REFERRAL_CONSENT_MISSING');
    await this.deliver(base, link.radiologyOrgId, req.referralEnvelope);
    const body = { sourceRef: req.sourceRef, facilityId: req.facilityId, serviceId: req.serviceId, slotStartsAt: req.slotStartsAt, patient: { kiorlyPatientRef: this.pseudonym(req.patient.externalId, link.registrationId, (req.patient as { dependantId?: string | null }).dependantId ?? null) },
      referral: { referralId: req.referral.referralId, version: req.referral.version, digestSha256: req.referral.digestSha256, consentToken: req.referral.consentToken } };
    const r = await this.call<{ bookingRef: string; status: 'CONFIRMED' | 'REQUESTED'; created: boolean }>(base, S.write, 'POST', `${P}/bookings`, body, {}, { 404: 'SERVICE_NOT_FOUND', 409: 'SLOT_TAKEN', 422: 'REFERRAL_NOT_VALID' });
    return { bookingRef: r.json.bookingRef, status: r.json.status, created: r.json.created };
  }
  async cancel(sourceRef: string) {
    const b = await this.prisma.imagingBooking.findUnique({ where: { id: sourceRef } });
    if (!b) throw new ImagingPortError('BOOKING_NOT_FOUND');
    const { base } = await this.linkOf(b.facilityId);
    await this.call(base, S.write, 'POST', `${P}/bookings/${encodeURIComponent(sourceRef)}/cancel`, undefined, {}, { 404: 'BOOKING_NOT_FOUND', 409: 'NOT_CANCELLABLE' });
    return { status: 'CANCELLED' as const };
  }
  async bookingStatus(sourceRef: string, facilityId: string) {
    const { base } = await this.linkOf(facilityId);
    return (await this.call<{ status: string; bookingRef: string }>(base, S.status, 'GET', `${P}/bookings/${encodeURIComponent(sourceRef)}`, undefined, {}, { 404: 'BOOKING_NOT_FOUND' })).json;
  }
  async relayReferralEvent(envelope: Record<string, unknown>, ctx?: { facilityId: string }) {
    if (!ctx?.facilityId) throw new ImagingPortError('FACILITY_NOT_LINKED');
    const { link, base } = await this.linkOf(ctx.facilityId);
    return this.deliver(base, link.radiologyOrgId, envelope);
  }
  /** 1.36.0: the centre's inbox for Kiorly, by organisation (the centre's own /v1/inbound/events takes only its own service principal). The centre dedupes on eventId. */
  private async deliver(base: string, organizationId: string, event: Record<string, unknown>) {
    const r = await this.call<{ outcome?: string }>(base, S.inbox, 'POST', `${P}/inbound/events`, { organizationId, source: 'kiorly', event }, {}, { 404: 'FACILITY_NOT_LINKED' });
    return { duplicate: r.json?.outcome === 'DUPLICATE_IGNORED' };
  }
  async patientReports(facilityId: string, patient: { externalId: string }): Promise<PortReportSummary[]> {
    const { link, base } = await this.linkOf(facilityId);
    const items = (await this.call<Array<PortReportSummary & { facilityId?: string }>>(base, S.reports, 'GET', `${P}/patients/${encodeURIComponent(this.pseudonym(patient.externalId, link.registrationId))}/reports?facilityId=${encodeURIComponent(facilityId)}`, undefined, {}, { 404: 'REPORT_NOT_FOUND' })).json ?? [];
    return items.map(({ facilityId: _f, ...r }) => r);
  }
  async patientReport(facilityId: string, patient: { externalId: string }, reportId: string): Promise<{ document: PortReportDocument; imagesAvailable: boolean }> {
    const { link, base } = await this.linkOf(facilityId);
    const r = await this.call<{ document: PortReportDocument; imagesAvailable: boolean }>(base, S.reports, 'GET', `${P}/patients/${encodeURIComponent(this.pseudonym(patient.externalId, link.registrationId))}/reports/${encodeURIComponent(reportId)}?facilityId=${encodeURIComponent(facilityId)}`, undefined, {}, { 404: 'REPORT_NOT_FOUND', 403: 'REPORT_NOT_FOUND' });
    return { document: r.json.document, imagesAvailable: !!r.json.imagesAvailable };
  }
  /** Ops (2c-A): the facilities a Radiology registration reports, with the organisation id, to link them. Does not need an existing link. */
  async candidates(registrationId: string): Promise<Array<ImagingFacilityFacts & { orgId: string }>> {
    const reg = await this.marketOwned.partnerRegistration.findUnique({ where: { id: registrationId } });
    if (!reg || reg.kind !== 'RADIOLOGY' || !reg.active || !reg.baseUrl) throw new ImagingPortError('REGISTRATION_NOT_FOUND');
    return ((await this.call<Facility[]>(reg.baseUrl.replace(/\/$/, ''), S.read, 'GET', `${P}/facilities`)).json ?? []).map((f) => ({ ...facts(f), orgId: f.organizationId }));
  }
  /** Not in the agreed contract yet: image access and sharing stay on the centre's own patient app. */
  async patientReportImages(): Promise<{ viewerUrl: string; expiresInSeconds: number }> { throw new ImagingPortError('IMAGES_NOT_OFFERED'); }
  async patientReportShare(): Promise<{ shareId: string; url: string; expiresAt: string }> { throw new ImagingPortError('SHARE_NOT_OFFERED'); }
}
