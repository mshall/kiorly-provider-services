import { decryptField } from '@kiorly/platform/common/crypto';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { LabClient, LabService } from '../lab/lab-public';
import { PartnerRegistry, PartnerRouting } from '@kiorly/platform/partners/partners-public';
import type { MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import type { ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import type { CollectionType, HomeAddress, HomeCoverage, LabTestRow, ReleasedReport, SlotRow } from './lab-site-core';
import type { BookingAvailability, DocumentIn, ImportSource, LabBookingSnapshot, LabQuoteFromLab, LabSiteBackend, LabTarget, OriginalDoc, SiteScope } from './lab-site.ports';

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * Production backend of the Laboratory adapter: a thin mapping over the EXISTING lab system. Prices, slots and order intake come from the Lab through LabClient/LabService; payment is Kiorly Pay;
 * results are the signed report versions in the patient vault. The site passes origin STOREFRONT (a direct order: never commissioned, source visible to the lab).
 * LabService keeps every gate it has (partner routing, per-organisation flag lab.kiorly_bookings, slot re-check, order verification): this class never bypasses one, and
 * `availability` reads the same switches so a published page can never look active while booking is off.
 */
export class MarketplaceLabBackend implements LabSiteBackend {
  constructor(
    private readonly db: PrismaService, private readonly client: LabClient, private readonly lab: LabService, private readonly records: ServiceHandles['records'],
    private readonly flags: FlagsService, private readonly routing: PartnerRouting, private readonly registry: PartnerRegistry, private readonly marketAccess: MarketplaceOwnedAccess, private readonly market = 'EG',
  ) {}

  // ───────────── scope ─────────────
  /**
   * The Lab registration that belongs to the site's organisation (PartnerConnection.orgRef = the lab tenant mapped to the canonical organisation) and the branches inside it.
   * A branch site is narrowed to the lab branch mapped to that canonical branch. Unmapped = empty = the site has no lab and every call is refused.
   */
  async scope(site: SiteScope): Promise<LabTarget> {
    const empty: LabTarget = { registrationId: null, labIds: [], labNames: {} };
    const orgMaps = await this.db.identityMapping.findMany({ where: { product: 'KIORLY_LAB', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId }, select: { localId: true }, take: 20 });
    if (!orgMaps.length) return empty;
    const conn = await this.db.partnerConnection.findFirst({ where: { kind: 'LAB', orgRef: { in: orgMaps.map((m) => m.localId) }, registrationId: { not: null } }, select: { registrationId: true }, orderBy: { createdAt: 'asc' } });
    if (!conn?.registrationId) return empty;
    const reg = conn.registrationId;
    let rows: LabTestRow[];
    try { rows = await this.testRows(reg, {}); } catch { return empty; }
    const known = new Map<string, { en: string | null; ar: string | null }>();
    for (const r of await this.rawTests(reg, {})) known.set(r.labId, { en: str(r.labName), ar: null });
    let labIds = [...new Set(rows.map((r) => r.labId))];
    if (site.branchId) {
      const bm = await this.db.identityMapping.findMany({ where: { product: 'KIORLY_LAB', status: 'ACTIVE', entityType: { in: ['BRANCH', 'FACILITY'] }, canonicalId: site.branchId }, select: { localId: true }, take: 50 });
      const mine = new Set(bm.map((m) => m.localId));
      labIds = labIds.filter((l) => mine.has(l));
    }
    return { registrationId: reg, labIds, labNames: Object.fromEntries(labIds.map((l) => [l, known.get(l) ?? { en: null, ar: null }])) };
  }

  async availability(t: LabTarget): Promise<BookingAvailability> {
    if (!t.registrationId) return { active: false, reason: 'LAB_NOT_CONNECTED' };
    const reg = await this.registry.registration(t.registrationId);
    if (!reg?.active) return { active: false, reason: 'PARTNER_PAUSED' };
    const global = await this.flags.isEnabled('kiorly.lab_bookings', { market: this.market });
    if (!global || !(await this.routing.orgAllows(t.registrationId, 'lab.kiorly_bookings'))) return { active: false, reason: 'BOOKINGS_SWITCHED_OFF' };
    return { active: true, reason: null };
  }

  // ───────────── catalogue, price, slots ─────────────
  private async rawTests(reg: string, q: { labId?: string }) { return (await this.client.tests({ ...(q.labId ? { labId: q.labId } : {}) }, reg)).data.items; }
  private async testRows(reg: string, q: { labId?: string }): Promise<LabTestRow[]> {
    return (await this.rawTests(reg, q)).map((r) => ({
      labId: r.labId, code: r.code, name: r.name, nameAr: str(r.nameAr), priceMinor: r.priceMinor, currency: 'EGP', sampleType: str(r.sampleType), homeCollection: !!r.homeCollection,
      preparation: str(r.preparation), preparationAr: str(r.preparationAr), turnaroundHours: typeof r.turnaroundHours === 'number' ? r.turnaroundHours : null,
    }));
  }
  async tests(t: LabTarget, q: { labId?: string }): Promise<LabTestRow[]> {
    if (!t.registrationId || (q.labId && !t.labIds.includes(q.labId))) return [];
    return (await this.testRows(t.registrationId, q.labId ? { labId: q.labId } : {})).filter((r) => t.labIds.includes(r.labId));
  }
  async quote(t: LabTarget, i: { labId: string; codes: string[]; collectionType: CollectionType }): Promise<LabQuoteFromLab> {
    if (!t.registrationId || !t.labIds.includes(i.labId)) throw new Error('OUT_OF_SCOPE');
    const d = (await this.client.quote({ labId: i.labId, testCodes: i.codes, collectionType: i.collectionType }, t.registrationId)).data;
    return { tests: d.tests, collectionFeeMinor: d.collectionFeeMinor ?? 0, currency: 'EGP' };
  }
  async slots(t: LabTarget, i: { labId: string; collectionType: CollectionType; from: Date; to: Date; codes: string[] }): Promise<SlotRow[]> {
    if (!t.registrationId || !t.labIds.includes(i.labId)) return [];
    return (await this.client.slots(i.labId, { collectionType: i.collectionType, from: i.from.toISOString(), to: i.to.toISOString(), tests: i.codes.join(',') }, t.registrationId)).data.slots;
  }
  /** Declared service areas of a branch (table LabSiteHomeArea, written by the lab). None declared = no restriction known here; the lab still checks at order intake. */
  async homeCoverage(t: LabTarget, labId: string): Promise<HomeCoverage | null> {
    if (!t.labIds.includes(labId)) return null;
    const rows = await this.db.labSiteHomeArea.findMany({ where: { labId, active: true }, select: { governorate: true, area: true }, take: 500 });
    if (!rows.length) return null;
    const areas: Record<string, string[]> = {}; const wholeGov = new Set<string>(); const govs = new Set<string>();
    for (const r of rows) { govs.add(r.governorate); if (r.area) (areas[r.governorate] ??= []).push(r.area); else wholeGov.add(r.governorate); }
    for (const g of wholeGov) delete areas[g];
    return { governorates: [...govs], ...(Object.keys(areas).length ? { areas } : {}) };
  }

  // ───────────── patient, documents ─────────────
  async ensureGuest(i: { sub: string; contact: { name: string; phone: string }; locale: string }): Promise<void> {
    const preferredLocale = ['ar', 'en', 'fr', 'es'].includes(i.locale) ? i.locale : 'ar';
    await this.db.patientProfile.upsert({ where: { sub: i.sub }, create: { sub: i.sub, phone: i.contact.phone, nameEn: i.contact.name, preferredLocale }, update: { phone: i.contact.phone, nameEn: i.contact.name, preferredLocale, deletedAt: null } });
  }
  /** The vault's own upload (type, size, signature and malware checks, digest). The patient keeps the original; the site holds the reference. */
  async storeOriginal(sub: string, doc: DocumentIn): Promise<OriginalDoc> {
    const r = await this.records.upload(sub, doc);
    const row = await this.marketAccess.sharedRecord().findUnique({ where: { id: r.id }, select: { sha256: true, sizeBytes: true, fileName: true, mimeType: true, title: true } });
    return { recordId: r.id, kind: 'UPLOAD', sha256: row?.sha256 ?? null, mimeType: row?.mimeType ?? null, sizeBytes: row?.sizeBytes ?? null, fileName: row?.fileName ?? null, title: row?.title ?? null };
  }
  async importable(sub: string, recordId: string): Promise<ImportSource | null> {
    const lo = await this.db.labOrder.findUnique({ where: { id: recordId } });
    if (lo && lo.sub === sub) {
      const tests = ((lo.tests as Array<{ code?: string; nameEn?: string }> | null) ?? []).map((t) => ({ code: str(t.code), name: str(t.nameEn) }));
      const status = lo.validUntil && lo.validUntil <= new Date() ? 'EXPIRED' : lo.status;
      return { original: { recordId: lo.id, kind: 'LAB_ORDER', sha256: lo.digestSha256, mimeType: null, sizeBytes: null, fileName: null, title: 'Electronic lab order' }, tests, labOrderId: lo.id, referrerClinicId: lo.issuerKind === 'KIORLY_CLINIC' ? lo.clinicId : null, orderStatus: status };
    }
    const rec = await this.marketAccess.sharedRecord().findUnique({ where: { id: recordId }, select: { id: true, sub: true, kind: true, status: true, sha256: true, mimeType: true, sizeBytes: true, fileName: true, title: true } });
    if (!rec || rec.sub !== sub || rec.kind !== 'UPLOAD' || rec.status !== 'ACTIVE') return null;
    return { original: { recordId: rec.id, kind: 'UPLOAD', sha256: rec.sha256, mimeType: rec.mimeType, sizeBytes: rec.sizeBytes, fileName: rec.fileName, title: rec.title }, tests: [], labOrderId: null, referrerClinicId: null, orderStatus: null };
  }

  // ───────────── booking (through LabService) ─────────────
  private async toSnap(id: string): Promise<LabBookingSnapshot | null> {
    const b = await this.db.labBooking.findUnique({ where: { id } });
    if (!b) return null;
    const p = await this.lab.present(b);
    return {
      bookingId: b.id, sub: b.sub, labId: b.labId, status: b.status, collectionType: b.collectionType === 'HOME' ? 'HOME' : 'WALK_IN', slotStartsAt: b.slotStartsAt.toISOString(), slotEndsAt: b.slotEndsAt.toISOString(),
      tests: (b.tests as unknown as Array<{ code: string; name: string; priceMinor: number }>).map((t) => ({ code: t.code, name: t.name, priceMinor: t.priceMinor })), subtotalMinor: b.subtotalMinor, collectionFeeMinor: b.collectionFeeMinor, totalMinor: b.totalMinor, currency: b.currency,
      payment: { paymentId: p.payment?.paymentId ?? null, status: p.payment?.status ?? null, checkoutUrl: p.payment?.checkoutUrl ?? null }, rejectionReason: b.rejectionReason, labOrderId: b.labOrderId, partnerOrderId: b.partnerOrderId, origin: b.origin,
    };
  }
  async book(i: { sub: string; t: LabTarget; labId: string; codes: string[]; collectionType: CollectionType; slot: SlotRow; address?: HomeAddress; labOrderId?: string | null; contactPhone?: string | null }): Promise<LabBookingSnapshot> {
    if (!i.t.registrationId || !i.t.labIds.includes(i.labId)) throw new Error('OUT_OF_SCOPE');
    const a = i.address;
    const out = await this.lab.book(i.sub, {
      labId: i.labId, partnerId: i.t.registrationId, testCodes: i.codes, collectionType: i.collectionType, slot: i.slot, ...(i.labOrderId ? { labOrderId: i.labOrderId } : {}),
      ...(i.collectionType === 'HOME' && a ? { address: { line1: a.line1 ?? '', ...(a.area ? { area: a.area } : {}), ...(a.governorate ? { governorate: a.governorate } : {}), ...(a.notes ? { notes: a.notes } : {}), ...((a.phone ?? i.contactPhone) ? { phone: (a.phone ?? i.contactPhone)! } : {}) } } : {}),
    }, { origin: 'STOREFRONT' });
    return (await this.toSnap(out.id))!;
  }
  async cancel(sub: string, bookingId: string): Promise<LabBookingSnapshot> { await this.lab.cancel(sub, bookingId); return (await this.toSnap(bookingId))!; }
  snapshot(bookingId: string): Promise<LabBookingSnapshot | null> { return this.toSnap(bookingId); }

  /** Report versions in the patient's vault for this booking's order: verified, active, or withdrawn. The record id is a handle into the patient's own vault; no values or links are copied. */
  async reports(sub: string, b: LabBookingSnapshot): Promise<ReleasedReport[]> {
    const ids = [b.partnerOrderId, b.bookingId].filter((x): x is string => !!x);
    const rows = await this.marketAccess.sharedRecord().findMany({ where: { sub, kind: 'LAB_RESULT' }, select: { id: true, sourceRef: true, reportVersion: true, verifyStatus: true, status: true, signedAt: true, payloadEnc: true }, orderBy: { createdAt: 'asc' }, take: 100 });
    const own = await this.db.labBooking.findUnique({ where: { id: b.bookingId }, select: { resultRecordId: true } });
    const out: ReleasedReport[] = [];
    for (const r of rows) {
      if (!this.recordBelongs(r, ids) && r.id !== own?.resultRecordId) continue;
      out.push({ recordId: r.id, reportId: r.sourceRef, version: r.reportVersion ?? 1, verifyStatus: r.verifyStatus ?? 'UNVERIFIED', active: r.status === 'ACTIVE', signedAt: r.signedAt ? r.signedAt.toISOString() : null });
    }
    return out;
  }
  /** The order id sits inside the encrypted payload (set when the lab released the version); it is read only to match, never returned. */
  private recordBelongs(r: { payloadEnc: string | null }, orderIds: string[]): boolean {
    if (!r.payloadEnc) return false;
    try { const p = JSON.parse(decryptField(r.payloadEnc)) as { orderId?: string }; return !!p.orderId && orderIds.includes(p.orderId); } catch { return false; }
  }
  async referrer(b: LabBookingSnapshot): Promise<{ applies: boolean; clinicId: string | null }> {
    if (!b.labOrderId) return { applies: false, clinicId: null };
    const o = await this.db.labOrder.findUnique({ where: { id: b.labOrderId }, select: { issuerKind: true, clinicId: true } });
    const applies = !!o && (o.issuerKind === 'KIORLY_CLINIC' || o.issuerKind === 'KIORLY_TELEMEDICINE');
    return { applies, clinicId: applies ? o!.clinicId : null };
  }
  async claimGuest(guestSub: string, sub: string): Promise<number> {
    const moved = await this.db.labBooking.updateMany({ where: { sub: guestSub }, data: { sub } });
    await this.db.patientProfile.updateMany({ where: { sub: guestSub }, data: { deletedAt: new Date() } });
    return moved.count;
  }
}
