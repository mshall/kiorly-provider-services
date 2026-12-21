import { createHash } from 'node:crypto';
import type { Provider } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FamilyHubService } from '@kiorly/platform/family-hub/family-hub-public';
import { authorize } from '@kiorly/platform/family-hub/family-hub-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { normalizeDistrict } from '@kiorly/platform/common/district';
import type { CredentialKind, NursingPackage, NursingProviderRow, NursingService } from './nursing-site-core';
import type { Charge, ChargeState, FamilyDecision, NursingSiteBackend, NursingTarget, SiteScope } from './nursing-site.ports';

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const posInt = (v: unknown): number | null => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : null; };
const minor = (v: unknown): number | null => { const n = Math.round(Number(v) * 100); return Number.isFinite(n) && n >= 0 ? n : null; };
const CRED: readonly CredentialKind[] = ['NURSE_AIDE', 'LPN', 'RN'];

/**
 * Production backend of the Nursing adapter: a thin mapping over the EXISTING platform. Providers, home fees, coverage districts and the home surcharge are the catalogue's own
 * (Provider rows of care type HOME_NURSING, which is how a Nurse edition of Clinic and a Clinic with home nurses both appear); family authority is the Family Hub rule set;
 * addresses stay in the patient's address book; money moves through PayService pay links and refunds. Nothing here is a second catalogue, family model or payment system.
 */
export class MarketplaceNursingBackend implements NursingSiteBackend {
  constructor(private readonly db: PrismaService, private readonly family: FamilyHubService, private readonly pay: PayService) {}

  async scope(site: SiteScope): Promise<NursingTarget> {
    const rows = site.branchId
      ? await this.db.identityMapping.findMany({ where: { product: 'KIORLY_CLINIC', status: 'ACTIVE', entityType: { in: ['BRANCH', 'FACILITY'] }, canonicalId: site.branchId }, select: { localId: true }, take: 50 })
      : await this.db.identityMapping.findMany({ where: { product: 'KIORLY_CLINIC', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId }, select: { localId: true }, take: 200 });
    const clinicIds = [...new Set(rows.map((r) => r.localId))];
    if (!clinicIds.length) return { providerIds: [], clinicIds: [] };
    const providers = await this.db.provider.findMany({ where: { clinicId: { in: clinicIds }, careType: 'HOME_NURSING', serviceLocations: { has: 'HOME' } }, select: { id: true, clinicId: true }, take: 300 });
    return { providerIds: providers.map((p) => p.id), clinicIds: [...new Set(providers.map((p) => p.clinicId))] };
  }

  private toRow(p: Provider): NursingProviderRow {
    const raw = (p.raw ?? {}) as { provider?: Record<string, any> };
    const pr = raw.provider ?? {};
    const services: NursingService[] = [];
    for (const f of (pr.fees ?? []) as any[]) {
      const home = (f?.serviceLocation ?? (p.serviceLocations.length === 1 ? p.serviceLocations[0] : 'IN_CLINIC')) === 'HOME';
      const amount = minor(f?.amount);
      if (!home || !f?.appointmentTypeId || amount == null) continue;
      const min = String(f.minCredential ?? '').toUpperCase() as CredentialKind;
      services.push({ typeId: String(f.appointmentTypeId), nameEn: str(f.nameEn), nameAr: str(f.nameAr), amountMinor: amount, currency: String(f.currency ?? p.currency ?? 'EGP'), durationMinutes: posInt(f.durationMinutes ?? f.duration) ?? 30, minCredential: CRED.includes(min) ? min : 'RN' });
    }
    const packages: NursingPackage[] = [];
    for (const k of (pr.packages ?? []) as any[]) {
      const price = minor(k?.price); const visits = posInt(k?.visits); const typeId = str(k?.appointmentTypeId);
      if (!k?.id || price == null || !visits || !typeId || !services.some((s) => s.typeId === typeId)) continue;
      packages.push({ packageId: String(k.id), typeId, nameEn: str(k.nameEn), nameAr: str(k.nameAr), visits, priceMinor: price, currency: String(k.currency ?? p.currency ?? 'EGP'), validDays: posInt(k.validDays) ?? 30 });
    }
    const fees: Record<string, number> = {};
    for (const [d, v] of Object.entries((pr.travelFees ?? {}) as Record<string, unknown>)) { const nd = normalizeDistrict(d); const m = minor(v); if (nd && m != null) fees[nd] = m; }
    const rec = (pr.recurrence ?? {}) as Record<string, unknown>;
    return {
      providerId: p.id, clinicId: p.clinicId, status: p.status, market: p.market, nameEn: p.nameEn, nameAr: p.nameAr, edition: p.edition === 'NURSE' ? 'NURSE' : p.edition === 'CLINIC' ? 'CLINIC' : 'OTHER',
      coverageDistricts: p.coverageDistricts, travelFeeMinor: p.homeSurchargeMinor ?? 0, travelFeeByDistrict: fees, currency: p.currency, services, packages,
      recurrence: { enabled: rec.enabled === true, maxVisitsPerWeek: posInt(rec.maxVisitsPerWeek) ?? 3, maxWeeks: posInt(rec.maxWeeks) ?? 8 },
      cancellationHours: posInt(pr.cancellationHours) ?? 24, noShowConsumesVisit: pr.noShowConsumesVisit === true, cancellationPolicy: str(pr.cancellationPolicy),
    };
  }
  async listProviders(t: NursingTarget): Promise<NursingProviderRow[]> {
    if (!t.providerIds.length) return [];
    const rows = await this.db.provider.findMany({ where: { id: { in: t.providerIds }, careType: 'HOME_NURSING' }, orderBy: { id: 'asc' }, take: 300 });
    return rows.map((p) => this.toRow(p));
  }
  async getProvider(t: NursingTarget, providerId: string): Promise<NursingProviderRow | null> {
    if (!t.providerIds.includes(providerId)) return null;
    const p = await this.db.provider.findUnique({ where: { id: providerId } });
    return p && p.careType === 'HOME_NURSING' ? this.toRow(p) : null;
  }

  async ensureGuest(i: { sub: string; contact: { name: string; phone: string }; locale: string }): Promise<void> {
    const preferredLocale = ['ar', 'en', 'fr', 'es'].includes(i.locale) ? i.locale : 'ar';
    await this.db.patientProfile.upsert({ where: { sub: i.sub }, create: { sub: i.sub, phone: i.contact.phone, nameEn: i.contact.name, preferredLocale }, update: { phone: i.contact.phone, nameEn: i.contact.name, preferredLocale, deletedAt: null } });
  }

  /** Family authority exactly as the Family Hub resolves it now (grants, co-guardians, expiry, revocation). An unreachable person and a missing one answer the same. */
  async familyAuthorize(actorSub: string, personKey: string | null, permission: 'BOOK' | 'VIEW' | 'PAY'): Promise<FamilyDecision> {
    const { people } = await this.family.people(actorSub);
    const d = authorize(people, personKey, permission, { requireSubject: true });
    if (!d.allowed || !d.person) return { allowed: false, code: d.code === 'ACTIVE_SUBJECT_REQUIRED' || d.code === 'PERMISSION_NOT_GRANTED' ? d.code : 'PERSON_NOT_AVAILABLE', subjectSub: null, subjectKey: null };
    return { allowed: true, code: 'OK', subjectSub: d.person.ownerSub, subjectKey: d.person.key };
  }
  /** District of an address-book entry that belongs to this account. The street line is never read. */
  async addressDistrict(sub: string, addressRef: string): Promise<string | null> {
    const a = await this.db.patientAddress.findFirst({ where: { id: addressRef, sub, deletedAt: null }, select: { district: true } });
    return a ? normalizeDistrict(a.district) : null;
  }

  /** A pay link keyed by the charge key: the same attempt always yields the same checkout (PayService makes the link and its intent idempotent). */
  async createCharge(i: { requestId: string; chargeKey: string; amountMinor: number; currency: string; clinicId: string }): Promise<Charge> {
    const token = `nrs_${createHash('sha256').update(i.chargeKey).digest('base64url').slice(0, 30)}`;
    const link = await this.pay.createPayLink({ token, clinicId: i.clinicId, amountMinor: i.amountMinor, currency: i.currency, externalRef: `nursing:${i.requestId}` });
    const intent = await this.pay.payLinkCheckout(token);
    return { reference: intent.id, amountMinor: i.amountMinor, currency: i.currency, expiresAt: link.expiresAt.toISOString() };
  }
  async chargeState(reference: string): Promise<ChargeState> {
    const p = await this.db.paymentIntent.findUnique({ where: { id: reference }, select: { status: true } });
    return (p?.status as ChargeState | undefined) ?? 'UNKNOWN';
  }
  async refund(i: { reference: string; amountMinor: number; key: string; reason: string }): Promise<{ refundedMinor: number }> {
    const r = await this.pay.refund(i.reference, { reason: i.reason, amountMinor: i.amountMinor, idempotencyKey: i.key });
    return { refundedMinor: (r as { amountMinor?: number } | null)?.amountMinor ?? i.amountMinor };
  }
  async claimGuest(guestSub: string, sub: string): Promise<number> {
    await this.db.patientProfile.updateMany({ where: { sub: guestSub }, data: { deletedAt: new Date() } });
    return 1;
  }
}
