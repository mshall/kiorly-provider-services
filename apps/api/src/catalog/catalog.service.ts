import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { MARKETPLACE_OWNED_ACCESS, type MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional, Inject } from '@nestjs/common';
import { Prisma, Provider } from '@kiorly/prisma-client';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError, badRequest, conflict, notFound, unavailable } from '@kiorly/platform/common/errors';
import { ProviderSignalsService } from '../provider-signals/provider-signals-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { KiorlyClient, KiorlyHttpError, KiorlyTransientError } from '@kiorly/platform/kiorly-link/kiorly-public';
import { MarketService } from '@kiorly/platform/market/market-public';
import { ProviderMarketGate } from '../provider-availability/provider-market.gate';
import { productForProvider } from '../provider-availability/provider-market.gate.core';
import { depositFromPolicy, PolicyService, majorToMinor } from '@kiorly/platform/policy/policy-public';
import { isListingRestricted } from './listing-restrictions';
import { listingShown } from './listing-gate';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { detectEmergency, EMERGENCY_GUIDANCE, isSpecialtyCode, mapSymptomToSpecialties, normalizeText, SPECIALTY_CODES, SPECIALTY_LABELS } from '@kiorly/platform/safety/safety-public';
import { DENTAL_CATEGORY, DENTAL_LABELS, DENTAL_MARKETPLACE_FLAG, DENTAL_SPECIALTY, isDentalCategory } from './dental-category';
import { CARE_TYPES, CareType, careTypeOf, mapProviderDto, normalizeDistrict, ServiceLocation } from './provider-mapper';
import type { LocaleSupport } from '@kiorly/contracts/i18n';
import { ANALYTICS_EVENT_TYPE, analyticsEventKey } from '@kiorly/contracts';
import type { AnalyticsEventName } from '@kiorly/contracts';
import { randomUUID } from 'node:crypto';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { careTypeDraft, professionBadgeDraft, PROVIDER_COPY, providerDraft, specialtyDraft } from '../i18n/provider-copy';
import { readProviderLocaleSupport } from '../i18n/provider-locale';

/** Sub-specialty filter value: a closed lowercase token shape, so no free text reaches the query (the projection stores the tokens as sent by the clinic app). */
const canonicalSubSpecialty = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9_ -]/g, '').slice(0, 60);
export interface SearchParams {
  q?: string; specialty?: string; subSpecialty?: string; governorate?: string; area?: string; minFee?: number; maxFee?: number; gender?: string; language?: string; minRating?: number;
  acceptsDeposit?: boolean; nextAvailable?: 'today' | 'tomorrow' | 'week'; sort?: 'earliest' | 'distance' | 'rating' | 'fee'; lat?: number; lng?: number; maxDistanceKm?: number; page?: number; pageSize?: number;
  /** Rev 2.3 (KXMDS01/02): care type category, visit location filter and the patient's district (home search). */
  careType?: string; serviceLocation?: string; district?: string; profession?: string;
  /** Founder decision A (27 Nov 2026): a provider appears ONLY in the market of its own country. ISO code of the market being browsed; absent = the platform default market. */
  market?: string;
}
export interface Slot { startsAt: string; endsAt: string; serviceLocation?: ServiceLocation; district?: string | null }
export interface SlotQuery { serviceLocation?: ServiceLocation; district?: string; lat?: number; lng?: number; fresh?: boolean }
/** KXMDS01: flag that gates each non-doctor care type (Doctors are always on). */
export const CARE_TYPE_FLAG: Record<CareType, string | null> = { DOCTORS: null, PHYSIOTHERAPY: 'kiorly.category.physiotherapy', HOME_NURSING: 'kiorly.category.nursing' };
export const CARE_TYPE_LABELS: Record<CareType, { en: string; ar: string }> = {
  DOCTORS: { en: 'Doctors', ar: 'أطباء' }, PHYSIOTHERAPY: { en: 'Physiotherapy', ar: 'علاج طبيعي' }, HOME_NURSING: { en: 'Home nursing', ar: 'تمريض منزلي' },
};
/** Profession-naming badge (KXMPR01). Draft AR/EN labels: NEEDS_HUMAN review (the Arabic Nurse product name is Q12; these are generic profession words). */
export const PROFESSION_BADGES: Record<string, { en: string; ar: string }> = {
  PHYSICIAN: { en: 'Verified doctor', ar: 'طبيب موثّق' }, DENTIST: { en: 'Verified dentist', ar: 'طبيب أسنان موثّق' },
  PHYSIOTHERAPIST: { en: 'Verified physiotherapist', ar: 'أخصائي علاج طبيعي موثّق' }, NURSE: { en: 'Verified nurse', ar: 'ممرض موثّق' },
};
const SYNC_CURSOR = 'catalog.sync.cursor';
/**
 * P3 row 2: fr/es MACHINE_DRAFT labels for the public catalogue. They are added to a payload ONLY when the launch-locked
 * platform.i18n_fr / platform.i18n_es flags evaluate ON for the market; with the gate OFF the response is byte-for-byte the old one.
 */
function copyFields(pick: (locale: 'fr' | 'es') => string | undefined, support: LocaleSupport | null): { fr?: string; es?: string } {
  if (!support) return {};
  const out: { fr?: string; es?: string } = {};
  if (support['fr']?.selectable) { const v = pick('fr'); if (v) out.fr = v; }
  if (support['es']?.selectable) { const v = pick('es'); if (v) out.es = v; }
  return out;
}
const pickDraft = (section: Readonly<Record<string, { readonly fr: string; readonly es: string }>>, key: string, locale: 'fr' | 'es') => providerDraft(section, key, locale);
function careTypeCopyFields(code: string, support: LocaleSupport | null): { labelFr?: string; labelEs?: string } {
  const out: { labelFr?: string; labelEs?: string } = {};
  if (support?.['fr']?.selectable) { const v = careTypeDraft(code, 'fr'); if (v) out.labelFr = v; }
  if (support?.['es']?.selectable) { const v = careTypeDraft(code, 'es'); if (v) out.labelEs = v; }
  return out;
}


/** Bounded fan-out: a page of search results asks Kiorly for slots per provider; unbounded parallelism queued behind the clinic's auth and timed out under load. */
async function mapLimit<T, R>(xs: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, async () => { while (next < xs.length) { const i = next++; out[i] = await fn(xs[i]!); } }));
  return out;
}

@Injectable()
export class CatalogService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('catalog');
  private slotCache = new Map<string, { at: number; slots: Slot[] }>();
  private timer?: NodeJS.Timeout;
  private warmTimer?: NodeJS.Timeout;
  /** Slice C T05: told when a listing that was LIVE stops being LIVE (paused, suspended, delisted, restricted), so the bookings already made with it get a resolution. Hooks never fail the sync. */
  private readonly supplyStopped: Array<(providerId: string, newStatus: string) => Promise<void>> = [];
  onSupplyStopped(fn: (providerId: string, newStatus: string) => Promise<void>) { this.supplyStopped.push(fn); }
  private async fireSupplyStopped(providerId: string, newStatus: string) {
    for (const fn of this.supplyStopped) await fn(providerId, newStatus).catch((e) => this.log.warn(`supply-stopped hook failed for ${providerId}: ${(e as Error).message}`));
  }
  constructor(private readonly prisma: PrismaService, private readonly kiorly: KiorlyClient, private readonly flags: FlagsService, private readonly markets: MarketService, private readonly policy: PolicyService, @Inject(MARKETPLACE_OWNED_ACCESS) private readonly marketAccess: MarketplaceOwnedAccess, @Optional() @Inject(SVC.availability) private readonly availability?: ServiceHandles['availability'], @Optional() private readonly signals?: ProviderSignalsService, @Optional() private readonly outbox?: OutboxService, @Optional() private readonly marketGate?: ProviderMarketGate) {}
  /** Read-only flag evaluation through the provider's own FlagsService; null when the fr/es language gate is OFF (the default). */
  private async copySupport(market = 'EG'): Promise<LocaleSupport | null> {
    const s = await readProviderLocaleSupport(this.flags, { market });
    return s['fr']?.selectable || s['es']?.selectable ? s : null;
  }

  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    // KXM-DS-07: every 5 minutes
    this.timer = setInterval(() => void this.syncOnce().catch((e) => this.log.warn(`provider sync failed: ${e.message}`)), 5 * 60_000);
    this.timer.unref();
    // keep the "earliest" index warm so a search never pays the cold fan-out
    this.warmTimer = setInterval(() => void this.warmSlotIndex().catch((e) => this.log.warn(`slot index warm failed: ${e.message}`)), 60_000);
    this.warmTimer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); if (this.warmTimer) clearInterval(this.warmTimer); }

  // ───────────── sync (KXM-DS-07) ─────────────

  /** Pull providers with updatedSince cursor; idempotent; never regresses a newer source version. */
  async syncOnce(opts: { full?: boolean } = {}): Promise<{ upserted: number; skipped: number; refused: number; pages: number }> {
    const cursorRow = await this.prisma.kvState.findUnique({ where: { key: SYNC_CURSOR } });
    const since = opts.full ? undefined : (cursorRow?.value as any)?.updatedSince;
    let page = 1, upserted = 0, skipped = 0, refused = 0, maxUpdated = since ? new Date(since) : new Date(0);
    const seen: string[] = [];
    for (;;) {
      const { data } = await this.kiorly.listProviders({ updatedSince: since, page, pageSize: 100 });
      for (const dto of data.items ?? []) {
        const row = mapProviderDto(dto);
        seen.push(row.id);
        const existing = await this.prisma.provider.findUnique({ where: { id: row.id }, select: { sourceVersion: true, specialty: true, market: true, status: true } });
        // Founder decision A (27 Nov 2026): an organisation belongs to its country for life. A listing that arrives under another market than the one it was projected under is
        // refused (kept where it is) and audited; the market is never rewritten by a sync. A correction is the documented super-admin data fix.
        if (existing && 'market' in row && row.market && existing.market !== row.market) {
          refused++;
          this.log.warn(`provider sync refused a market change id=${row.id} (${existing.market} -> ${row.market})`);
          const recent = await this.prisma.auditLog.findFirst({ where: { action: 'provider.market_change_refused', resource: 'Provider', resourceId: row.id, createdAt: { gt: new Date(Date.now() - 24 * 3600_000) } }, select: { id: true } });
          if (!recent) await this.prisma.auditLog.create({ data: { actor: 'system:provider-sync', action: 'provider.market_change_refused', resource: 'Provider', resourceId: row.id, metadata: { from: existing.market, to: row.market, clinicId: row.clinicId } } }).catch(() => undefined);
          const ru = new Date(row.sourceVersion); if (ru > maxUpdated) maxUpdated = ru; // the cursor moves on: a refused listing is not fetched again every cycle
          continue;
        }
        if (existing && existing.sourceVersion > row.sourceVersion && existing.specialty === row.specialty) { skipped++; continue; }
        const { id, raw, ...rest } = row;
        // OB-18: a credential-led restriction keeps the listing RESTRICTED whatever Kiorly says, until an operator lifts it
        if ((rest as { status?: string }).status === 'LIVE' && (await isListingRestricted(this.prisma, (rest as { tenantId?: string | null }).tenantId))) (rest as { status?: string }).status = 'RESTRICTED';
        await this.prisma.provider.upsert({ where: { id }, create: { id, raw, ...rest } as any, update: { raw, ...rest, syncedAt: new Date() } as any });
        this.invalidateSlots(row.clinicianId);
        upserted++;
        const nowStatus = String((rest as { status?: string }).status ?? '');
        if (existing?.status === 'LIVE' && nowStatus && nowStatus !== 'LIVE') await this.fireSupplyStopped(id, nowStatus);
        const u = new Date(row.sourceVersion);
        if (u > maxUpdated) maxUpdated = u;
      }
      if (page * (data.pageSize ?? 100) >= (data.total ?? 0) || !(data.items ?? []).length) break;
      page++;
    }
    if (opts.full) {
      const gone = await this.prisma.provider.findMany({ where: { id: { notIn: seen }, status: { in: ['LIVE', 'PAUSED'] } }, select: { id: true, status: true } });
      await this.prisma.provider.updateMany({ where: { id: { notIn: seen }, status: { in: ['LIVE', 'PAUSED'] } }, data: { status: 'DELISTED' } });
      for (const g of gone) if (g.status === 'LIVE') await this.fireSupplyStopped(g.id, 'DELISTED');
    }
    if (maxUpdated.getTime() > 0) await this.prisma.kvState.upsert({ where: { key: SYNC_CURSOR }, create: { key: SYNC_CURSOR, value: { updatedSince: new Date(maxUpdated.getTime() - 1000).toISOString() } }, update: { value: { updatedSince: new Date(maxUpdated.getTime() - 1000).toISOString() } } });
    return { upserted, skipped, refused, pages: page };
  }

  invalidateSlots(clinicianId?: string) {
    // the persisted "earliest" index goes stale with the cache: re-index on the next search / warmer tick
    void this.prisma.provider.updateMany({ where: clinicianId ? { clinicianId } : {}, data: { slotIndexedAt: null } }).catch(() => undefined);
    if (!clinicianId) return void this.slotCache.clear();
    for (const k of this.slotCache.keys()) if (k.includes(`|${clinicianId}|`)) this.slotCache.delete(k);
  }

  /**
   * "Earliest" index. Slots live in Kiorly, so ordering the whole catalogue by next availability needs a cached per-provider value:
   * `Provider.nextSlotAt` (in-clinic, 7-day horizon) + `slotIndexedAt`. A row is stale when never indexed, older than SLOT_INDEX_TTL_MS or its slot is in the past.
   * Stale rows are re-indexed (8 at a time, oldest first, within a deadline) before the SQL ORDER BY runs; a 60 s warmer keeps the index warm so searches normally refresh nothing.
   */
  async refreshSlotIndex(staleWhere: Prisma.Sql | null, o: { deadlineMs?: number; limit?: number } = {}): Promise<{ refreshed: number; stale: number }> {
    const ttl = cfg().slotIndexTtlMs;
    const stale = Prisma.sql`(p."slotIndexedAt" IS NULL OR p."slotIndexedAt" < ${new Date(Date.now() - ttl)} OR (p."nextSlotAt" IS NOT NULL AND p."nextSlotAt" < now()))`;
    const w = staleWhere ? Prisma.sql`${staleWhere} AND ${stale}` : stale;
    const rows = await this.prisma.$queryRaw<Provider[]>(Prisma.sql`SELECT p.* FROM "Provider" p WHERE p.status = 'LIVE' AND ${w} ORDER BY p."slotIndexedAt" ASC NULLS FIRST, p.id LIMIT ${o.limit ?? 500}`);
    if (!rows.length) return { refreshed: 0, stale: 0 };
    const marketplaceOn = await this.flags.isEnabled('kiorly.marketplace', { market: 'EG' });
    const deadline = Date.now() + (o.deadlineMs ?? cfg().slotIndexDeadlineMs);
    let refreshed = 0;
    await mapLimit(rows, 8, async (r) => {
      if (Date.now() > deadline) return;
      const { typeId } = this.typeFor(r, 'IN_CLINIC');
      const homeOnly = r.serviceLocations.length > 0 && !r.serviceLocations.includes('IN_CLINIC');
      let next: Date | null = null;
      if (marketplaceOn && typeId && !homeOnly) {
        try {
          const from = new Date();
          const slots = await this.slots(r, typeId, from, new Date(from.getTime() + 7 * 86400_000), { serviceLocation: 'IN_CLINIC' });
          const first = slots.map((s) => new Date(s.startsAt).getTime()).filter((t) => t >= Date.now()).sort((a, b) => a - b)[0];
          next = first !== undefined ? new Date(first) : null;
        } catch {
          // transient failure: keep the old value and retry in ~30 s instead of hammering a struggling clinic
          await this.prisma.provider.updateMany({ where: { id: r.id }, data: { slotIndexedAt: new Date(Date.now() - ttl + 30_000) } }).catch(() => undefined);
          return;
        }
      }
      await this.prisma.provider.updateMany({ where: { id: r.id }, data: { nextSlotAt: next, slotIndexedAt: new Date() } });
      refreshed++;
    });
    return { refreshed, stale: rows.length };
  }

  /** Background warmer (every 60 s): re-index every stale LIVE provider, in bounded batches. */
  async warmSlotIndex() {
    for (let i = 0; i < 20; i++) { const r = await this.refreshSlotIndex(null, { limit: 200, deadlineMs: 30_000 }); if (r.stale < 200) break; }
  }

  // ───────────── reads ─────────────

  async getRow(id: string): Promise<Provider> {
    const p = await this.prisma.provider.findUnique({ where: { id } });
    if (!p) throw notFound('PROVIDER_NOT_FOUND', 'Provider not found');
    return p;
  }

  /**
   * G01 S12-R024/R021: a row served to a patient by id follows the same rule as search: an organisation that switched its marketplace listing off
   * (clinic.kiorly_listing, effective or dependency-off) is not found here either. Internal callers (booking, ports, care plans) keep `getRow`.
   */
  async getPublicRow(id: string): Promise<Provider> {
    const p = await this.getRow(id);
    if (p.tenantId) { const d = await this.flags.evaluate('clinic.kiorly_listing', { market: p.market, orgId: p.tenantId }); if (!listingShown(d)) throw notFound('PROVIDER_NOT_FOUND', 'Provider not found'); }
    return p;
  }

  /** Public profile (KXM-PR-01/02/04): photo, titles, specialty, languages, fees, clinic, verification, cancellation policy. */
  async profile(id: string, channel?: string) {
    const p = await this.getPublicRow(id);
    // AH-C3 slice 2 (D-AR PMA): detail route C1. Channel unknown = Marketplace mode; CLINIC_LINK is provider-owned.
    if (!this.marketGate) throw new Error('ProviderMarketGate is not wired');
    await this.marketGate.assertChannelAccess({ market: p.market, product: productForProvider(p), channel, operationClass: 'C1', providerOrgId: p.tenantId ?? undefined, branchId: p.clinicId ?? undefined, marketplaceMode: 'MARKETPLACE_DISCOVERY' });
    const raw: any = p.raw ?? {};
    const prov = raw.provider ?? {};
    const marketplaceOn = await this.flags.isEnabled('kiorly.marketplace', { market: p.market });
    const copy = await this.copySupport(p.market);
    const badge = p.profession ? PROFESSION_BADGES[p.profession] ?? null : null;
    return {
      id: p.id, status: p.status, bookable: p.status === 'LIVE' && marketplaceOn, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty, subSpecialties: p.subSpecialties, languages: p.languages, gender: p.gender,
      titleEn: prov.titleEn ?? null, titleAr: prov.titleAr ?? null, photoUrl: prov.photoUrl ?? prov.photoRelativePath ?? null, verified: p.status === 'LIVE', // only verified (LIVE) listings are bookable (ON-03)
      fees: (prov.fees ?? []).map((f: any) => { const home = this.feeLocation(p, f) === 'HOME'; const sur = home ? Math.round(Number(f.homeSurcharge ?? 0) * 100) : 0; return { typeId: f.appointmentTypeId, nameEn: f.nameEn, nameAr: f.nameAr, amountMinor: Math.round(Number(f.amount) * 100), currency: f.currency, serviceLocation: home ? 'HOME' : 'IN_CLINIC', homeSurchargeMinor: sur, totalMinor: Math.round(Number(f.amount) * 100) + sur }; }),
      clinic: { id: p.clinicId, ...(raw.clinic ?? {}), phone: raw.clinic?.phone ?? null },
      rating: { average: p.ratingAvg, count: p.ratingCount },
      cancellationPolicy: prov.cancellationPolicy ?? raw.cancellationPolicy ?? null,
      acceptsDeposit: p.acceptsDeposit,
      profession: p.profession, careType: p.careType, edition: p.edition, professionBadge: badge ? { ...badge, ...copyFields((l) => professionBadgeDraft(p.profession!, l), copy) } : null, verificationRegister: p.verificationRegister,
      categoryEnabled: (await this.careTypeEnabled(p.careType as CareType, p.market)).enabled,
      serviceLocations: p.serviceLocations, assignsClinician: p.assignsClinician,
      // coverage DISTRICTS only (KXMDS05): the provider's home address is never part of the projection
      homeVisit: { enabled: this.isHomeEnabled(p) && (await this.flags.isEnabled('kiorly.home_visits', { market: p.market })), coverageDistricts: p.coverageDistricts, homeSurchargeMinor: this.isHomeEnabled(p) ? p.homeSurchargeMinor ?? 0 : null },
      shareUrl: `${cfg().publicBaseUrl.replace(/:\d+$/, '')}/doctors/${p.id}`,
    };
  }

  /**
   * Deposit policy for a visit type. Precedence: explicit provider amount > DEPOSIT_DEFAULT_MINOR (fixed, 0 = unset) > the market policy `pay.deposit_default`
   * (PROPOSED_DEFAULT delegated by founder 23 Nov 2026: 10% of the consultation fee, capped at 200 major units), which applies ONLY to providers that enabled
   * deposits (acceptsDeposit / depositRequired). Providers that did not enable deposits never get one. The cancel-window forfeiture rule is unchanged (booking).
   */
  depositFor(p: Provider, typeId: string, o: { home?: boolean } = {}): { required: boolean; amountMinor: number; policy?: 'HOME_DEFAULT_REQUIRED_AMOUNT_UNSET' | 'MARKET_DEFAULT_PERCENT' } {
    const f = ((p.raw as any)?.provider?.fees ?? []).find((x: any) => x.appointmentTypeId === typeId);
    if (f?.depositAmount) return { required: true, amountMinor: Math.round(Number(f.depositAmount) * 100) };
    const enabled = Boolean(p.acceptsDeposit || f?.depositRequired);
    const marketDefault = () => {
      if (!enabled || !f?.amount) return 0;
      const pol = this.policy.get('pay.deposit_default', { market: p.market, orgId: p.clinicId }).value;
      return depositFromPolicy(majorToMinor(Number(f.amount), f.currency ?? 'EGP'), f.currency ?? 'EGP', pol);
    };
    // BR54: a deposit is required BY DEFAULT for home visits. The amount is a business decision (KX-12, NEEDS_HUMAN) and is never invented: HOME_DEPOSIT_DEFAULT_MINOR (else DEPOSIT_DEFAULT_MINOR); 0 = unset => no deposit collected and the booking says so.
    if (o.home) {
      const amt = cfg().homeDepositDefaultMinor || cfg().depositDefaultMinor || marketDefault();
      return amt > 0 ? { required: true, amountMinor: amt, ...(!(cfg().homeDepositDefaultMinor || cfg().depositDefaultMinor) && { policy: 'MARKET_DEFAULT_PERCENT' as const }) } : { required: false, amountMinor: 0, policy: 'HOME_DEFAULT_REQUIRED_AMOUNT_UNSET' };
    }
    if (enabled && cfg().depositDefaultMinor > 0) return { required: true, amountMinor: cfg().depositDefaultMinor };
    const pct = marketDefault();
    if (pct > 0) return { required: true, amountMinor: pct, policy: 'MARKET_DEFAULT_PERCENT' };
    return { required: false, amountMinor: 0 };
  }
  feeFor(p: Provider, typeId: string): number | null {
    const f = ((p.raw as any)?.provider?.fees ?? []).find((x: any) => x.appointmentTypeId === typeId);
    return f ? Math.round(Number(f.amount) * 100) : null;
  }

  /** Slots from Kiorly's engine, cached 60 s (KXM-BK-01). */
  async slots(p: Provider, typeId: string, from: Date, to: Date, opts: SlotQuery = {}): Promise<Slot[]> {
    const home = opts.serviceLocation === 'HOME';
    const district = home ? opts.district : undefined;
    // the cache key carries location + district (never coordinates or an address)
    const key = `${p.clinicId}|${p.clinicianId}|${typeId}|${from.toISOString().slice(0, 13)}|${to.toISOString().slice(0, 13)}|${home ? `HOME:${district ?? ''}` : 'IN_CLINIC'}`;
    const hit = this.slotCache.get(key);
    if (!opts.fresh && hit && Date.now() - hit.at < cfg().slotCacheTtlMs) return hit.slots;
    try {
      const { data } = await this.kiorly.slots(p.clinicId, { clinicianId: p.clinicianId, typeId, from: from.toISOString(), to: to.toISOString(), ...(home ? { serviceLocation: 'HOME', district, lat: opts.lat, lng: opts.lng } : {}) });
      const slots: Slot[] = ((data as any)?.slots ?? data ?? []).map((s: any) => ({ startsAt: s.startsAt, endsAt: s.endsAt, serviceLocation: (s.serviceLocation === 'HOME' || home ? 'HOME' : 'IN_CLINIC') as ServiceLocation, district: s.district ?? (home ? district ?? null : null) }));
      this.slotCache.set(key, { at: Date.now(), slots });
      return slots;
    } catch (e) {
      if (e instanceof KiorlyHttpError && e.status === 404) throw notFound('LISTING_NOT_LIVE', 'Listing is not live');
      if (e instanceof KiorlyHttpError && e.status === 422 && (e.code === 'OUT_OF_COVERAGE' || e.body?.code === 'OUT_OF_COVERAGE')) throw await this.outOfCoverage(p, district ?? e.body?.district, e.body?.alternatives);
      if (e instanceof KiorlyTransientError) throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy, try again shortly');
      throw e;
    }
  }

  /** KXMHV02: 422 OUT_OF_COVERAGE with an explanation, the provider's covered districts and in-zone alternatives (never an address). */
  async outOfCoverage(p: Provider, district?: string | null, alternatives?: unknown): Promise<ApiError> {
    const d = normalizeDistrict(district) ?? undefined;
    const hidden = d ? await this.listingHiddenTenants(p.market) : [];
    const suggested = d ? await this.prisma.provider.findMany({ where: { status: 'LIVE', market: p.market, ...(hidden.length ? { OR: [{ tenantId: null }, { tenantId: { notIn: hidden } }] } : {}), careType: p.careType, id: { not: p.id }, serviceLocations: { has: 'HOME' }, coverageDistricts: { has: d } }, take: 3, select: { id: true, nameEn: true, nameAr: true, careType: true } }) : [];
    return new ApiError(422, 'OUT_OF_COVERAGE', 'This provider does not visit your district', {
      district: d, coverageDistricts: p.coverageDistricts, alternatives: Array.isArray(alternatives) ? alternatives : [], suggestedProviders: suggested,
      explanation: { en: 'This provider does not visit your district yet. Pick another address or another provider.', ar: 'هذا المقدم لا يغطي منطقتك حاليًا. اختر عنوانًا آخر أو مقدمًا آخر.', ...copyFields((l) => pickDraft(PROVIDER_COPY.catalogExplanations, 'outOfCoverage', l), await this.copySupport(p.market)) },
    });
  }

  /** Pure local coverage precheck (projection); Kiorly stays the authority and may still answer 422. */
  coversDistrict(p: Provider, district: string): boolean {
    return p.coverageDistricts.length === 0 ? true : p.coverageDistricts.includes(district);
  }
  isHomeEnabled(p: Provider): boolean { return p.serviceLocations.includes('HOME'); }
  /** A fee entry names its visit location; entries without one belong to the provider's only location (nurses are home-only), else IN_CLINIC. */
  feeLocation(p: Provider, f: any): ServiceLocation { return (f?.serviceLocation ?? (p.serviceLocations.length === 1 ? p.serviceLocations[0] : 'IN_CLINIC')) as ServiceLocation; }

  /** Visit type to show/book for a location: home fees carry `serviceLocation: HOME`; legacy single-fee providers fall back to fees[0]. */
  typeFor(p: Provider, location: ServiceLocation): { typeId: string | undefined; fee: any | undefined } {
    const fees = ((p.raw as any)?.provider?.fees ?? []) as any[];
    const want = fees.find((f) => this.feeLocation(p, f) === location);
    const f = want ?? (location === 'HOME' && !p.serviceLocations.includes('HOME') ? undefined : fees[0]);
    return { typeId: f?.appointmentTypeId, fee: f };
  }

  /** Is the care-type category visible? Doctors always; physiotherapy/nursing follow their flags (launch-locked => hidden until evidence). */
  async careTypeEnabled(ct: CareType, market = 'EG') {
    const key = CARE_TYPE_FLAG[ct];
    if (!key) return { enabled: true, key: null as string | null, reason: 'ON', scope: undefined as string | undefined };
    const r = await this.flags.evaluate(key, { market });
    return { enabled: r.effective, key, reason: r.reason, scope: r.scope as string | undefined };
  }
  /**
   * G01 S12-R024: the organisations whose marketplace listing is switched off (clinic.kiorly_listing) among the LIVE listings of a market. Search hides them in SQL; the counts and
   * suggestions below use the same decision so a surface next to search never counts or names a provider that search does not show. Nothing is deleted: the flag back ON shows them again.
   */
  private async listingHiddenTenants(market: string): Promise<string[]> {
    const rows = await this.prisma.provider.findMany({ where: { status: 'LIVE', market, tenantId: { not: null } }, distinct: ['tenantId'], select: { tenantId: true } });
    const hidden: string[] = [];
    for (const r of rows) { const t = r.tenantId as string; const d = await this.flags.evaluate('clinic.kiorly_listing', { market, orgId: t }); if (!(d.effective || d.reason === 'DEPENDENCY_OFF')) hidden.push(t); }
    return hidden;
  }
  async careTypes(market = 'EG') {
    const hidden = await this.listingHiddenTenants(market);
    const shown = hidden.length ? { OR: [{ tenantId: null }, { tenantId: { notIn: hidden } }] } : {};
    const counts = await this.prisma.provider.groupBy({ by: ['careType'], where: { status: 'LIVE', market, ...shown }, _count: true });
    const copy = await this.copySupport(market);
    // fr/es are additive labelFr/labelEs (MACHINE_DRAFT) and exist only while the launch-locked language gate is ON.
    const base = await Promise.all(CARE_TYPES.map(async (code) => { const e = await this.careTypeEnabled(code, market); return { code: code as string, labelEn: CARE_TYPE_LABELS[code].en, labelAr: CARE_TYPE_LABELS[code].ar, enabled: e.enabled, flag: e.key, reason: e.reason, providerCount: e.enabled ? counts.find((c) => c.careType === code)?._count ?? 0 : 0, ...careTypeCopyFields(code, copy) }; }));
    // Dental (KDE): listed ONLY while dental.marketplace is ON. OFF = the entry does not exist at all (no tile, no locked chip). Counts the same listings the general search shows.
    const d = await this.dentalCategoryEnabled(market);
    if (!d.enabled) return base;
    const dentists = await this.prisma.provider.count({ where: { status: 'LIVE', market, ...shown, specialty: DENTAL_SPECIALTY, careType: { in: await this.enabledCareTypes(market) } } });
    return [...base, { code: DENTAL_CATEGORY, labelEn: DENTAL_LABELS.en, labelAr: DENTAL_LABELS.ar, enabled: true, flag: DENTAL_MARKETPLACE_FLAG, reason: d.reason, providerCount: dentists, ...careTypeCopyFields(DENTAL_CATEGORY, copy) }];
  }
  async dentalCategoryEnabled(market = 'EG') {
    const r = await this.flags.evaluate(DENTAL_MARKETPLACE_FLAG, { market });
    return { enabled: r.effective, reason: r.reason as string };
  }
  private async enabledCareTypes(market = 'EG'): Promise<CareType[]> {
    const on: CareType[] = [];
    for (const ct of CARE_TYPES) if ((await this.careTypeEnabled(ct, market)).enabled) on.push(ct);
    return on;
  }

  /** District directory for the home-visit picker (district-level only; no addresses). */
  async homeDistricts() {
    const market = (cfg().defaultMarket ?? 'EG').toString().trim().toUpperCase(); // the market search defaults to; never another country's providers
    const hidden = await this.listingHiddenTenants(market);
    const gate = hidden.length ? Prisma.sql`AND (p."tenantId" IS NULL OR p."tenantId" NOT IN (${Prisma.join(hidden)}))` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ district: string; governorate: string | null; providers: bigint }[]>(Prisma.sql`
      SELECT d AS district, min(p.governorate) AS governorate, count(*)::bigint AS providers
      FROM "Provider" p, unnest(p."coverageDistricts") AS d
      WHERE p.status = 'LIVE' AND p.market = ${market} AND 'HOME' = ANY(p."serviceLocations") ${gate} GROUP BY d ORDER BY d`);
    return rows.map((r) => ({ district: r.district, governorate: r.governorate, homeEnabledProviders: Number(r.providers) }));
  }

  /** KXMOP06 + home-visit release gate: >= 50 home-enabled providers PER launch cluster (cluster = governorate). A human still records GHV1/GHV2. */
  async homeGateMetric(min = cfg().homeGateMinProviders) {
    const rows = await this.prisma.$queryRaw<{ cluster: string | null; providers: bigint; physios: bigint; nurses: bigint }[]>(Prisma.sql`
      SELECT lower(coalesce(governorate, 'unknown')) AS cluster, count(*)::bigint AS providers,
        count(*) FILTER (WHERE "careType" = 'PHYSIOTHERAPY')::bigint AS physios, count(*) FILTER (WHERE "careType" = 'HOME_NURSING')::bigint AS nurses
      FROM "Provider" WHERE status = 'LIVE' AND 'HOME' = ANY("serviceLocations") GROUP BY 1 ORDER BY 1`);
    const clusters = rows.map((r) => ({ cluster: r.cluster ?? 'unknown', homeEnabledProviders: Number(r.providers), byCareType: { doctors: Number(r.providers) - Number(r.physios) - Number(r.nurses), physiotherapy: Number(r.physios), homeNursing: Number(r.nurses) }, threshold: min, met: Number(r.providers) >= min }));
    return { threshold: min, clusterBasis: 'governorate', clusters, anyMet: clusters.some((c) => c.met), allMet: clusters.length > 0 && clusters.every((c) => c.met) };
  }

  async search(q: SearchParams) {
    const emergency = detectEmergency(q.q);
    // `?pageSize=abc` arrives as NaN, which `??` keeps and Math.min/max propagate: the query then had no LIMIT and returned the whole catalogue. Anything non-finite falls back to the default.
    const finite = (n: number | undefined, d: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : d);
    const page = Math.min(100_000, Math.max(1, finite(q.page, 1)));
    const pageSize = Math.min(30, Math.max(1, finite(q.pageSize, 10)));
    if (emergency.emergency) {
      await this.track('emergency_guidance_shown', { code: emergency.categories[0] });
      return { emergency: { ...EMERGENCY_GUIDANCE, categories: emergency.categories }, items: [], total: 0, page, pageSize, specialties: [] };
    }
    const mapped = q.q ? mapSymptomToSpecialties(q.q) : [];
    const live = await this.markets.liveMarkets(); // market.<cc>.live gate: non-live countries are hidden from search
    const wanted = (q.market ?? cfg().defaultMarket ?? 'EG').toString().trim().toUpperCase();
    if (q.market !== undefined && !/^[A-Z]{2}$/.test(wanted)) throw badRequest('INVALID_MARKET', 'market must be a two-letter country code');
    // Depth Master 04: ONE decision (market flag, policy mode and pause, marketplace readiness) answers whether this market is open. A closed market returns no providers and no count; the client shows one notice and one action.
    const availability = await this.availability?.publicDecision(wanted, { district: normalizeDistrict(q.district ?? q.area) ?? undefined, mode: 'MARKETPLACE_DISCOVERY', operationClass: 'C9' }); // a district opened on its own (policy scope EG:MAADI) opens search for that district only
    const marketplaceFlag = await this.flags.isEnabled('kiorly.marketplace', { market: 'EG' });
    const copy = await this.copySupport(wanted);
    // kiorly.marketplace OFF alone keeps providers browsable (clinic phone, no slots, not bookable): only a closed market or a prelaunch/paused policy hides them.
    if (!live.length || !live.includes(wanted) || (availability?.state === 'PRELAUNCH' && marketplaceFlag)) return { items: [], total: 0, page, pageSize, sort: q.sort ?? 'earliest', specialties: [], marketsLive: live, ...(availability ? { availability } : {}) };
    const where: Prisma.Sql[] = [Prisma.sql`p.status = 'LIVE'`, Prisma.sql`p.market = ${wanted}`]; // never another country's providers
    // ── Rev 2.3 (KXMDS01/02): care type, visit location, district. Disabled categories are never shown; an explicit request for one is 403 FEATURE_DISABLED.
    let careType: CareType | undefined;
    if (isDentalCategory(q.careType)) {
      // Dental is a view over the existing dentist listings (specialty dentistry), not a care type of its own: the listing is the same row general search returns.
      if (!(await this.dentalCategoryEnabled(wanted)).enabled) await this.flags.assertEnabled(DENTAL_MARKETPLACE_FLAG, { market: wanted });
      where.push(Prisma.sql`p.specialty = ${DENTAL_SPECIALTY}`);
      where.push(Prisma.sql`p."careType" IN (${Prisma.join(await this.enabledCareTypes(wanted))})`);
    } else if (q.careType) {
      careType = String(q.careType).toUpperCase() as CareType;
      if (!(CARE_TYPES as readonly string[]).includes(careType)) throw badRequest('INVALID_CARE_TYPE', `careType must be ${CARE_TYPES.join('|')}`);
      const e = await this.careTypeEnabled(careType);
      if (!e.enabled) await this.flags.assertEnabled(e.key!, { market: 'EG' });
      where.push(Prisma.sql`p."careType" = ${careType}`);
    } else {
      const on: string[] = [];
      for (const ct of CARE_TYPES) if ((await this.careTypeEnabled(ct)).enabled) on.push(ct);
      where.push(Prisma.sql`p."careType" IN (${Prisma.join(on)})`);
    }
    const location = q.serviceLocation ? (String(q.serviceLocation).toUpperCase() as ServiceLocation) : undefined;
    if (location && !['IN_CLINIC', 'HOME'].includes(location)) throw badRequest('INVALID_SERVICE_LOCATION', 'serviceLocation must be IN_CLINIC|HOME');
    const homeOn = await this.flags.isEnabled('kiorly.home_visits', { market: 'EG' });
    const district = q.district === undefined || q.district === '' ? undefined : normalizeDistrict(q.district) ?? undefined;
    if (q.district && !district) throw badRequest('INVALID_DISTRICT', 'district must be a district code such as "nasr-city" (never an address)');
    if (location === 'HOME') {
      if (!homeOn) await this.flags.assertEnabled('kiorly.home_visits', { market: 'EG' });
      if (!district) throw badRequest('DISTRICT_REQUIRED', 'Home search needs the patient district');
      where.push(Prisma.sql`'HOME' = ANY(p."serviceLocations") AND ${district} = ANY(p."coverageDistricts")`); // only in-zone providers return
    } else if (location === 'IN_CLINIC') where.push(Prisma.sql`('IN_CLINIC' = ANY(p."serviceLocations") OR cardinality(p."serviceLocations") = 0)`);
    else if (!homeOn) where.push(Prisma.sql`('IN_CLINIC' = ANY(p."serviceLocations") OR cardinality(p."serviceLocations") = 0)`); // home-only providers are not bookable while home visits are OFF
    if (q.profession) where.push(Prisma.sql`p.profession = ${String(q.profession).toUpperCase()}`);
    const specialty = q.specialty && isSpecialtyCode(q.specialty) ? q.specialty : q.specialty;
    if (specialty) where.push(Prisma.sql`p.specialty = ${specialty}`);
    // A market that chose a specialty subset in the onboarding wizard shows only that subset (EG, SA and AE have no plan and keep the whole catalogue)
    for (const m of live) { const sub = await this.markets.enabledSpecialties(m); if (sub) where.push(Prisma.sql`(p.market <> ${m} OR p.specialty IN (${Prisma.join(sub.map((x) => x.code))}))`); }
    if (q.q?.trim()) {
      const n = normalizeText(q.q);
      const toks = n.split(' ').filter((t) => t.length >= 2);
      const like = toks.length ? Prisma.join(toks.map((t) => Prisma.sql`p."searchText" ILIKE ${'%' + t + '%'}`), ' AND ') : Prisma.sql`TRUE`;
      const specs = mapped.length ? Prisma.sql`OR p.specialty IN (${Prisma.join(mapped)})` : Prisma.empty;
      where.push(Prisma.sql`((${like}) OR similarity(p."searchText", ${n}) > 0.25 ${specs})`);
    }
    if (q.subSpecialty) where.push(Prisma.sql`EXISTS (SELECT 1 FROM unnest(p."subSpecialties") s WHERE lower(s) = ${canonicalSubSpecialty(q.subSpecialty)})`);
    if (q.governorate) where.push(Prisma.sql`lower(p.governorate) = ${q.governorate.toLowerCase()}`);
    if (q.area) where.push(Prisma.sql`lower(p.area) = ${q.area.toLowerCase()}`);
    if (q.minFee !== undefined) where.push(Prisma.sql`p."maxFeeMinor" >= ${Math.round(q.minFee * 100)}`);
    if (q.maxFee !== undefined) where.push(Prisma.sql`p."minFeeMinor" <= ${Math.round(q.maxFee * 100)}`);
    if (q.gender) where.push(Prisma.sql`p.gender = ${q.gender.toUpperCase()}`);
    if (q.language) where.push(Prisma.sql`${q.language.toLowerCase()} = ANY(p.languages)`);
    if (q.minRating !== undefined) where.push(Prisma.sql`p."ratingAvg" >= ${q.minRating}`);
    if (q.acceptsDeposit !== undefined) where.push(Prisma.sql`p."acceptsDeposit" = ${q.acceptsDeposit}`);
    const hasGeo = q.lat !== undefined && q.lng !== undefined;
    const dist = hasGeo
      ? Prisma.sql`(6371 * acos(least(1, cos(radians(${q.lat})) * cos(radians(p.latitude)) * cos(radians(p.longitude) - radians(${q.lng})) + sin(radians(${q.lat})) * sin(radians(p.latitude)))))`
      : Prisma.sql`NULL::float`;
    if (hasGeo && q.maxDistanceKm) where.push(Prisma.sql`p.latitude IS NOT NULL AND ${dist} <= ${q.maxDistanceKm}`);
    const sort = q.sort ?? 'earliest';
    // Org-level listing gate (clinic.kiorly_listing) is applied IN SQL so total + pagination stay exact: resolve it per matching tenant first.
    const tenants = await this.prisma.$queryRaw<{ t: string; m: string }[]>(Prisma.sql`SELECT DISTINCT p."tenantId" t, p.market m FROM "Provider" p WHERE p."tenantId" IS NOT NULL AND ${Prisma.join(where, ' AND ')}`);
    const hidden: string[] = [];
    for (const t of tenants) { const d = await this.flags.evaluate('clinic.kiorly_listing', { market: t.m, orgId: t.t }); if (!(d.effective || d.reason === 'DEPENDENCY_OFF')) hidden.push(t.t); }
    if (hidden.length) where.push(Prisma.sql`(p."tenantId" IS NULL OR p."tenantId" NOT IN (${Prisma.join(hidden)}))`);
    const whereSql = Prisma.join(where, ' AND ');
    const wantsSlots = sort === 'earliest' || !!q.nextAvailable;
    // Indexed path: in-clinic searches order/filter by the persisted next-slot index (whole catalogue, unrated included, SQL pagination).
    // HOME searches are district-specific (never cached globally) and the matching set is the in-zone providers only: bounded in-memory path.
    const indexed = wantsSlots && location !== 'HOME';
    const memorySlotSort = wantsSlots && !indexed;
    let slotWhere = whereSql;
    if (indexed) {
      await this.refreshSlotIndex(whereSql);
      if (q.nextAvailable) {
        const end = new Date(); end.setUTCHours(23, 59, 59, 999);
        if (q.nextAvailable === 'tomorrow') end.setUTCDate(end.getUTCDate() + 1);
        if (q.nextAvailable === 'week') end.setUTCDate(end.getUTCDate() + 7);
        slotWhere = Prisma.sql`${whereSql} AND p."nextSlotAt" >= now() AND p."nextSlotAt" <= ${end}`;
      }
    }
    const tie = Prisma.sql`, p.id ASC`; // deterministic order => stable pagination
    const earliestOrder = Prisma.sql`(CASE WHEN p."nextSlotAt" >= now() THEN p."nextSlotAt" END) ASC NULLS LAST, p."ratingAvg" DESC, p."ratingCount" DESC${tie}`;
    // Patient feedback engine: "top rated" is Bayesian-weighted ((C*m + avg*n) / (C + n), C = 5 reviews, m = 4.0), so one 5-star review never outranks 40 reviews at 4.8
    const bayes = Prisma.sql`((5 * 4.0 + p."ratingAvg" * p."ratingCount") / (5 + p."ratingCount")) DESC, p."ratingCount" DESC`;
    const order = sort === 'distance' && hasGeo ? Prisma.sql`distance ASC NULLS LAST${tie}` : sort === 'rating' ? Prisma.sql`${bayes}${tie}` : sort === 'fee' ? Prisma.sql`p."minFeeMinor" ASC NULLS LAST${tie}` : indexed ? earliestOrder : Prisma.sql`p."ratingAvg" DESC, p."ratingCount" DESC${tie}`;
    const limit = memorySlotSort ? 120 : pageSize;
    const offset = memorySlotSort ? 0 : (page - 1) * pageSize;
    const rows = await this.prisma.$queryRaw<(Provider & { distance: number | null })[]>(Prisma.sql`SELECT p.*, ${dist} AS distance FROM "Provider" p WHERE ${slotWhere} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`);
    const totalRow = await this.prisma.$queryRaw<{ c: bigint }[]>(Prisma.sql`SELECT count(*)::bigint c FROM "Provider" p WHERE ${slotWhere}`);
    let total = Number(totalRow[0]?.c ?? 0);
    const visible = rows;

    const marketplaceOn = marketplaceFlag && (availability ? availability.bookingOpen : true); // an emergency pause keeps providers browsable but never bookable
    const items = await mapLimit(visible, 8, async (r) => {
      const loc: ServiceLocation = location ?? (r.serviceLocations.includes('IN_CLINIC') || !r.serviceLocations.length ? 'IN_CLINIC' : 'HOME');
      const { typeId, fee } = this.typeFor(r, loc);
      let nextSlots: Slot[] | null = null;
      let slotsUnavailable = false;
      if (marketplaceOn && typeId && (loc === 'IN_CLINIC' || (district && homeOn))) {
        try {
          const from = new Date();
          nextSlots = (await this.slots(r, typeId, from, new Date(from.getTime() + 7 * 86400_000), { serviceLocation: loc, district })).slice(0, 3);
        } catch { slotsUnavailable = true; }
      }
      const base = fee ? Math.round(Number(fee.amount) * 100) : null;
      const sur = fee?.homeSurcharge ? Math.round(Number(fee.homeSurcharge) * 100) : r.homeSurchargeMinor ?? 0;
      return {
        profession: r.profession, careType: r.careType, edition: r.edition, serviceLocations: r.serviceLocations, coverageDistricts: r.coverageDistricts, assignsClinician: r.assignsClinician,
        professionBadge: r.profession && PROFESSION_BADGES[r.profession] ? { ...PROFESSION_BADGES[r.profession]!, ...copyFields((l) => professionBadgeDraft(r.profession!, l), copy) } : null,
        homeVisit: { enabled: this.isHomeEnabled(r) && homeOn, homeSurchargeMinor: this.isHomeEnabled(r) ? sur : null, visitFeeIncludingSurchargeMinor: loc === 'HOME' && base !== null ? base + sur : null },
        id: r.id, nameEn: r.nameEn, nameAr: r.nameAr, clinicNameEn: r.clinicNameEn, clinicNameAr: r.clinicNameAr, specialty: r.specialty, governorate: r.governorate, area: r.area,
        minFeeMinor: r.minFeeMinor, maxFeeMinor: r.maxFeeMinor, currency: r.currency, rating: { average: r.ratingAvg, count: r.ratingCount }, acceptsDeposit: r.acceptsDeposit, languages: r.languages, gender: r.gender,
        distanceKm: r.distance, verified: true,
        ...(r.serviceLocations.includes('IN_CLINIC') && r.latitude != null && r.longitude != null ? { latitude: r.latitude, longitude: r.longitude } : {}), bookable: marketplaceOn && !!typeId && (loc === 'IN_CLINIC' || homeOn), defaultTypeId: typeId ?? null, defaultServiceLocation: loc, nextSlots, slotsUnavailable, sponsored: false,
        ...(marketplaceOn ? {} : { clinicPhone: (r.raw as any)?.clinic?.phone ?? null }),
      };
    });
    let out = items;
    if (q.nextAvailable && memorySlotSort) {
      const end = new Date();
      end.setUTCHours(23, 59, 59, 999);
      if (q.nextAvailable === 'tomorrow') end.setUTCDate(end.getUTCDate() + 1);
      if (q.nextAvailable === 'week') end.setUTCDate(end.getUTCDate() + 7);
      out = out.filter((i) => i.nextSlots?.[0] && new Date(i.nextSlots[0].startsAt) <= end);
      total = out.length;
    }
    if (memorySlotSort) {
      out.sort((a, b) => (a.nextSlots?.[0] ? new Date(a.nextSlots[0].startsAt).getTime() : Infinity) - (b.nextSlots?.[0] ? new Date(b.nextSlots[0].startsAt).getTime() : Infinity) || (b.rating.average - a.rating.average) || (b.rating.count - a.rating.count) || (a.id < b.id ? -1 : 1));
      out = out.slice((page - 1) * pageSize, page * pageSize);
    }
    await this.track('results_viewed', { code: q.q ? 'keyword' : 'browse', specialtyCode: specialty ?? mapped[0], careType, serviceLocation: location, district });
    // Comparison data on the card itself, so nobody has to open each profile: where the rating comes from, and the operational signals under the publication rules (sparse or disputed = suppressed).
    const sig = this.signals ? await this.signals.forProviders(out.map((i) => i.id)).catch(() => new Map()) : new Map();
    out = out.map((i) => ({ ...i, reviews: { verifiedCount: i.rating.count, provenance: 'COMPLETED_ENCOUNTER' as const, moderated: true as const }, ...(sig.get(i.id) ? { signals: sig.get(i.id) } : {}) }));
    return { items: out, total, page, pageSize, sort, specialties: mapped.map((c) => ({ code: c, ...SPECIALTY_LABELS[c], ...copyFields((l) => specialtyDraft(c, l), copy) })), ...(availability ? { availability } : {}) };
  }

  async specialties(market?: string) {
    // Complete catalogue, alphabetical by English name (clients re-sort by the active language). fr/es MACHINE_DRAFT labels are added
    // only while the launch-locked language gate is ON; the gate OFF response is the same { code, en, ar } payload as before.
    const copy = await this.copySupport(market?.trim().toUpperCase() || cfg().defaultMarket || 'EG');
    const all = SPECIALTY_CODES.map((code) => ({ code, ...SPECIALTY_LABELS[code], ...copyFields((l) => specialtyDraft(code, l), copy) })).sort((a, b) => a.en.localeCompare(b.en, 'en'));
    const cc = market?.trim().toUpperCase();
    if (!cc || !/^[A-Z]{2}$/.test(cc)) return all;
    const sub = await this.markets.enabledSpecialties(cc); // the subset chosen in the market wizard, with the market's own names; null = the whole catalogue
    return sub ? sub.map((x) => ({ code: x.code, ar: x.nameAr, en: x.nameEn, ...copyFields((l) => specialtyDraft(x.code, l), copy) })).sort((a, b) => a.en.localeCompare(b.en, 'en')) : all;
  }

  // ───────────── analytics (KXM-DS-08) — never records free text ─────────────

  /** RULE (Rev 2.3): no patient addresses in analytics; location is the DISTRICT code only (a slug), plus care type and visit location. */
  async track(name: string, d: { specialtyCode?: string; providerId?: string; code?: string; market?: string; district?: string | null; careType?: string; serviceLocation?: string; actionId?: string } = {}) {
    // D09 wave 3: emit analytics.event.recorded.v1 through the outbox (the marketplace owns analytics); best effort, never failed by analytics.
    if (!this.outbox) return;
    const action = name as AnalyticsEventName;
    const eventKey = analyticsEventKey(action, d.actionId ?? randomUUID());
    const data = { eventKey, action, market: d.market ?? 'EG', occurredAt: new Date().toISOString(), specialtyCode: d.specialtyCode, providerId: d.providerId, code: d.code, district: normalizeDistrict(d.district) ?? undefined, careType: d.careType, serviceLocation: d.serviceLocation };
    await this.outbox.enqueue(this.prisma, { type: ANALYTICS_EVENT_TYPE, aggregateType: 'AnalyticsEvent', aggregateId: eventKey, payload: data, dedupeKey: eventKey }).catch(() => undefined);
  }

  async recordProfileView(providerId: string) {
    const p = await this.getPublicRow(providerId);
    const date = new Date(new Date().toISOString().slice(0, 10));
    await this.prisma.profileViewDaily.upsert({ where: { providerId_date: { providerId: p.id, date } }, create: { providerId: p.id, date, views: 1 }, update: { views: { increment: 1 }, pushedAt: null } });
    return { ok: true };
  }

  /** Daily push of completed days; re-sending a day replaces it on Kiorly (idempotent). */
  async pushProfileViews(): Promise<{ pushed: number }> {
    const today = new Date(new Date().toISOString().slice(0, 10));
    const rows = await this.prisma.profileViewDaily.findMany({ where: { pushedAt: null, date: { lt: today } } });
    if (!rows.length) return { pushed: 0 };
    const providers = await this.prisma.provider.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.providerId))] } } });
    const byProv = new Map(providers.map((p) => [p.id, p]));
    const byClinic = new Map<string, { clinicianId: string; date: string; views: number }[]>();
    for (const r of rows) {
      const p = byProv.get(r.providerId);
      if (!p) continue;
      const list = byClinic.get(p.clinicId) ?? [];
      list.push({ clinicianId: p.clinicianId, date: r.date.toISOString().slice(0, 10), views: r.views });
      byClinic.set(p.clinicId, list);
    }
    let pushed = 0;
    for (const [clinicId, items] of byClinic) {
      for (let i = 0; i < items.length; i += 400) {
        const chunk = items.slice(i, i + 400);
        await this.kiorly.syncProfileViews({ clinicId, items: chunk });
        pushed += chunk.length;
      }
    }
    await this.prisma.profileViewDaily.updateMany({ where: { pushedAt: null, date: { lt: today } }, data: { pushedAt: new Date() } });
    return { pushed };
  }

  /** KXM-OP-01: provider directory with listing status mirrored from Kiorly. */
  /**
   * Ops provider directory. `markets` is required for Control Center resource ABAC
   * (empty ⇒ no rows). Ownership is Provider.market from the DB — never client headers.
   */
  async opsList(q: { status?: string; q?: string; take?: number; page?: number; markets?: string[]; scopeWhere?: Prisma.ProviderWhereInput }) {
    const take = Math.min(Math.max(1, Number.isFinite(q.take) ? Math.floor(q.take!) : 50), 200);
    const page = Math.min(100_000, Math.max(1, Number.isFinite(q.page) ? Math.floor(q.page!) : 1));
    const markets = q.markets ?? [];
    if (!markets.length) return { total: 0, items: [] };
    const where: Prisma.ProviderWhereInput = {
      market: { in: markets },
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { searchText: { contains: normalizeText(q.q) } } : {}),
      // Caller's assignment tuples (OR of complete market × tenant seats) — ANDed so it can only narrow.
      ...(q.scopeWhere ? { AND: [q.scopeWhere] } : {}),
    };
    const [total, rows] = await Promise.all([this.prisma.provider.count({ where }), this.prisma.provider.findMany({ where, orderBy: { syncedAt: 'desc' }, take, skip: (page - 1) * take, select: { id: true, profession: true, careType: true, serviceLocations: true, coverageDistricts: true, clinicId: true, clinicianId: true, status: true, nameEn: true, nameAr: true, specialty: true, governorate: true, market: true, ratingAvg: true, ratingCount: true, sourceVersion: true, syncedAt: true } })]);
    return { total, items: rows };
  }

  async updateRating(providerId: string, avg: number, count: number) {
    await this.prisma.provider.updateMany({ where: { id: providerId }, data: { ratingAvg: avg, ratingCount: count } });
  }
}
