import { Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_ACCESS, type MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import type { BookingIntent, Provider } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { BookingService } from '../booking/booking-public';
import { CatalogService } from '../catalog/catalog-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import type { PriorVisit, SlotRow, Window } from './clinic-site-core';
import type { BookingSnapshot, ClinicSiteBackend, ClinicTarget, DepositCheckout, FeeEntry, ProviderRow, ReleasedDocument, SiteScope } from './clinic-site.ports';

const DEAD = ['CANCELLED', 'EXPIRED', 'INTENT'];
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80).slice(0, 30) : []);
const num = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/**
 * Production backend of the Clinic adapter: a thin mapping over the EXISTING booking system. Holds, confirmations, cancellations, reschedules, deposits and the Clinic calendar writes are the
 * ones BookingService and PayService already perform for the app; the site only passes channel CLINIC_LINK (a direct booking: never commissioned, source visible to reception) and its slug.
 * BookingService keeps every gate it has (marketplace flag, listing state, market, reliability, launch gate): this class never bypasses one.
 */
export class MarketplaceClinicBackend implements ClinicSiteBackend {
  constructor(private readonly db: PrismaService, private readonly booking: BookingService, private readonly catalog: CatalogService, private readonly pay: PayService, private readonly flags: FlagsService, @Inject(MARKETPLACE_OWNED_ACCESS) private readonly marketAccess: MarketplaceOwnedAccess, private readonly now: () => Date = () => new Date()) {}

  // ───────────── scope ─────────────
  /** Clinic ids behind the site, from the canonical identity mapping (organisation, or branch for a branch site). Unmapped = empty = the site has no Clinic and every call is refused. */
  async scope(site: SiteScope): Promise<ClinicTarget> {
    const rows = site.branchId
      ? await this.db.identityMapping.findMany({ where: { product: 'KIORLY_CLINIC', status: 'ACTIVE', entityType: { in: ['BRANCH', 'FACILITY'] }, canonicalId: site.branchId }, select: { localId: true }, take: 50 })
      : await this.db.identityMapping.findMany({ where: { product: 'KIORLY_CLINIC', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId }, select: { localId: true }, take: 200 });
    return { clinicIds: [...new Set(rows.map((r) => r.localId))] };
  }

  // ───────────── catalog ─────────────
  private async depositsOn(market: string): Promise<boolean> { return this.flags.isEnabled('kiorly.pay_deposits', { market }); }
  private async toRow(p: Provider, depositsOn?: boolean): Promise<ProviderRow> {
    const raw = (p.raw ?? {}) as { provider?: Record<string, any>; clinic?: Record<string, any> };
    const on = depositsOn ?? (await this.depositsOn(p.market));
    const fees: FeeEntry[] = [];
    for (const f of (raw.provider?.fees ?? []) as any[]) {
      if (!f?.appointmentTypeId || this.catalog.feeLocation(p, f) !== 'IN_CLINIC') continue; // home visits belong to the nursing lane, not to the Clinic site
      const dep = on ? this.catalog.depositFor(p, String(f.appointmentTypeId)) : { required: false, amountMinor: 0 };
      fees.push({
        typeId: String(f.appointmentTypeId), nameEn: str(f.nameEn), nameAr: str(f.nameAr), amountMinor: Math.round(Number(f.amount) * 100), currency: String(f.currency ?? p.currency ?? 'EGP'), durationMinutes: num(f.durationMinutes ?? f.duration),
        depositRequired: dep.required, depositMinor: dep.amountMinor, followUpWindowDays: num(f.followUpWindowDays), insurers: strs(f.insurers ?? raw.provider?.insurers ?? raw.clinic?.insurers),
      });
    }
    return {
      tenantId: p.tenantId, providerId: p.id, clinicId: p.clinicId, clinicianId: p.clinicianId, status: p.status, market: p.market, nameEn: p.nameEn, nameAr: p.nameAr, clinicNameEn: p.clinicNameEn, clinicNameAr: p.clinicNameAr,
      specialty: p.specialty, languages: p.languages, addressEn: str(raw.clinic?.addressEn), addressAr: str(raw.clinic?.addressAr), nextSlotAt: p.nextSlotAt ? p.nextSlotAt.toISOString() : null,
      cancellationPolicy: str(raw.provider?.cancellationPolicy), fees,
    };
  }
  async listProviders(t: ClinicTarget, q: { clinicId?: string; specialty?: string; search?: string }): Promise<ProviderRow[]> {
    if (!t.clinicIds.length || (q.clinicId && !t.clinicIds.includes(q.clinicId))) return [];
    const rows = await this.db.provider.findMany({
      where: { clinicId: q.clinicId ? q.clinicId : { in: t.clinicIds }, careType: 'DOCTORS', ...(q.specialty ? { specialty: { equals: q.specialty, mode: 'insensitive' as const } } : {}), ...(q.search ? { searchText: { contains: q.search.toLowerCase() } } : {}) },
      orderBy: [{ clinicId: 'asc' }, { id: 'asc' }], take: 300,
    });
    const on = rows.length ? await this.depositsOn(rows[0]!.market) : false;
    return Promise.all(rows.map((p) => this.toRow(p, on)));
  }
  async getProvider(t: ClinicTarget, providerId: string): Promise<ProviderRow | null> {
    if (!t.clinicIds.length) return null;
    const p = await this.db.provider.findFirst({ where: { id: providerId, clinicId: { in: t.clinicIds } } });
    return p ? this.toRow(p) : null;
  }

  // ───────────── availability ─────────────
  async slots(p: ProviderRow, typeId: string, from: Date, to: Date, fresh: boolean): Promise<SlotRow[]> {
    const row = await this.db.provider.findUniqueOrThrow({ where: { id: p.providerId } });
    return (await this.catalog.slots(row, typeId, from, to, { fresh })).filter((s) => !s.serviceLocation || s.serviceLocation === 'IN_CLINIC').map((s) => ({ startsAt: new Date(s.startsAt).toISOString(), endsAt: new Date(s.endsAt).toISOString() }));
  }
  /** The Clinic's own slot engine already excludes absences. This is the second line of defence against the slot cache: absence windows the clinic published on the listing, when it publishes them. */
  async absences(p: ProviderRow, from: Date, to: Date): Promise<Window[]> {
    const row = await this.db.provider.findUnique({ where: { id: p.providerId }, select: { raw: true } });
    const list = ((row?.raw as { provider?: { absences?: unknown } } | null)?.provider?.absences ?? []) as Array<{ from?: string; to?: string }>;
    return list.filter((a) => a?.from && a?.to && Date.parse(a.to) > from.getTime() && Date.parse(a.from) < to.getTime()).map((a) => ({ from: new Date(a.from!).toISOString(), to: new Date(a.to!).toISOString() }));
  }

  // ───────────── identity ─────────────
  async priorVisits(sub: string, p: ProviderRow): Promise<PriorVisit[]> {
    const done = await this.db.bookingIntent.findMany({ where: { sub, clinicId: p.clinicId, clinicianId: p.clinicianId, status: 'COMPLETED' }, orderBy: { startsAt: 'desc' }, take: 20 });
    if (!done.length) return [];
    const sites = await this.db.clinicSiteBooking.findMany({ where: { bookingId: { in: done.map((b) => b.id) } }, select: { bookingId: true, quoteId: true } });
    const quotes = await this.db.clinicSiteQuote.findMany({ where: { quoteId: { in: sites.map((s) => s.quoteId).filter((x): x is string => !!x) } }, select: { quoteId: true, followUpFree: true } });
    const free = new Set(sites.filter((s) => quotes.find((q) => q.quoteId === s.quoteId)?.followUpFree).map((s) => s.bookingId));
    return done.map((b) => ({ clinicianId: b.clinicianId, clinicId: b.clinicId, typeId: b.typeId, completedAt: (b.terminalAt ?? b.endsAt).toISOString(), wasFollowUp: free.has(b.id) }));
  }
  /** A guest has a patient profile (name and phone, nothing else) and NO sign-in. It exists only so the booking system can book; a verified claim later moves its bookings to the real Passport subject. */
  async ensureGuest(i: { sub: string; contact: { name: string; phone: string }; locale: string }): Promise<void> {
    const preferredLocale = ['ar', 'en', 'fr', 'es'].includes(i.locale) ? i.locale : 'ar';
    await this.db.patientProfile.upsert({ where: { sub: i.sub }, create: { sub: i.sub, phone: i.contact.phone, nameEn: i.contact.name, preferredLocale }, update: { phone: i.contact.phone, nameEn: i.contact.name, preferredLocale, deletedAt: null } });
  }

  // ───────────── booking (through BookingService) ─────────────
  private async snap(id: string): Promise<BookingSnapshot> {
    const b = await this.db.bookingIntent.findUniqueOrThrow({ where: { id } });
    return this.toSnap(b);
  }
  private async toSnap(b: BookingIntent): Promise<BookingSnapshot> {
    let disruption: BookingSnapshot['disruption'] = null;
    if (['PENDING_CLINIC', 'CONFIRMED'].includes(b.status) && b.startsAt > this.now()) {
      const d = (await this.booking.present(b)).disruption;
      disruption = d ? { reason: d.reason, options: d.options } : null;
    }
    return {
      bookingId: b.id, sub: b.sub, status: b.status, depositStatus: b.depositStatus, depositAmountMinor: b.depositAmountMinor, currency: b.currency, startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString(),
      holdExpiresAt: b.status === 'HELD' && b.holdExpiresAt ? b.holdExpiresAt.toISOString() : null, providerId: b.providerId, clinicId: b.clinicId, typeId: b.typeId, channel: b.channel, version: b.version,
      appointmentId: b.kiorlyAppointmentId, cancellationReason: b.cancellationReason, failureCode: b.failureCode, disruption,
    };
  }
  async hold(i: { sub: string; p: ProviderRow; typeId: string; startsAt: string; endsAt: string; bookingPageSlug: string }): Promise<BookingSnapshot> {
    const out = await this.booking.createIntent(i.sub, { providerId: i.p.providerId, typeId: i.typeId, startsAt: i.startsAt, endsAt: i.endsAt, channel: 'CLINIC_LINK', bookingPageSlug: i.bookingPageSlug, serviceLocation: 'IN_CLINIC' });
    return this.snap(out.id);
  }
  async releaseHold(sub: string, bookingId: string) { await this.booking.release(sub, bookingId); return this.snap(bookingId); }
  async confirm(i: { sub: string; bookingId: string; consent: boolean }) { await this.booking.confirm(i.sub, i.bookingId, { marketplaceConsent: i.consent }); return this.snap(i.bookingId); }
  async cancel(i: { sub: string; bookingId: string; reason?: string }) { await this.booking.cancel(i.sub, i.bookingId, i.reason); return this.snap(i.bookingId); }
  async reschedule(i: { sub: string; bookingId: string; startsAt: string; endsAt: string }) { await this.booking.reschedule(i.sub, i.bookingId, { startsAt: i.startsAt, endsAt: i.endsAt }); return this.snap(i.bookingId); }
  async snapshot(bookingId: string): Promise<BookingSnapshot | null> { const b = await this.booking.byId(bookingId); return b ? this.toSnap(b) : null; }

  async depositCheckout(i: { sub: string; bookingId: string }): Promise<DepositCheckout> {
    const c = await this.booking.depositCheckout(i.sub, i.bookingId);
    return { reference: c.paymentId, amountMinor: c.amountMinor, currency: c.currency, expiresAt: new Date(this.now().getTime() + 30 * 60_000).toISOString() };
  }
  /**
   * Same rule and the SAME reason string as BookingService.onDepositCaptured, so both reach the payment service with one idempotency key (`refund:<booking>:CAPTURED_FOR_INACTIVE_BOOKING`):
   * money captured for a booking that is no longer live goes back to the payer exactly once, whichever of the two runs first.
   */
  async refundDeposit(bookingId: string, _reason: string): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'> {
    const b = await this.db.bookingIntent.findUnique({ where: { id: bookingId } });
    if (!b || b.depositStatus !== 'PAID' || !DEAD.includes(b.status)) return 'NOTHING_TO_REFUND';
    await this.pay.refundForBooking(bookingId, 'CAPTURED_FOR_INACTIVE_BOOKING');
    await this.db.bookingIntent.updateMany({ where: { id: bookingId, depositStatus: 'PAID' }, data: { depositStatus: 'REFUNDED' } });
    return 'REFUNDED';
  }

  /** Metadata of what the Clinic released to this patient's own vault around this visit. Content is never copied: the patient opens it in the authenticated vault. */
  async releasedDocuments(sub: string, b: BookingSnapshot): Promise<ReleasedDocument[]> {
    const from = new Date(Date.parse(b.startsAt) - 12 * 3_600_000); const to = new Date(Date.parse(b.startsAt) + 30 * 86_400_000);
    const rows = await this.marketAccess.sharedRecord().findMany({ where: { sub, status: 'ACTIVE', clinicId: b.clinicId, kind: { in: ['VISIT_SUMMARY', 'PRESCRIPTION', 'LAB_RESULT'] }, signedAt: { gte: from, lte: to } }, orderBy: { signedAt: 'asc' }, take: 20, select: { id: true, kind: true, title: true, signedAt: true } });
    return rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, signedAt: r.signedAt ? r.signedAt.toISOString() : null }));
  }

  async claimGuest(guestSub: string, sub: string): Promise<number> {
    const moved = await this.db.bookingIntent.updateMany({ where: { sub: guestSub }, data: { sub } });
    await this.db.patientProfile.updateMany({ where: { sub: guestSub }, data: { deletedAt: this.now() } });
    return moved.count;
  }
}
