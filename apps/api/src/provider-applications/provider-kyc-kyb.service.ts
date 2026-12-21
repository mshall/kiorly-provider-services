import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { badRequest, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';
import { ProviderApplicationsService } from './provider-applications.service';

type KycPort = {
  startCheck(i: { idempotencyKey: string; subjectRef: string; givenName: string; familyName: string }): Promise<{ provenance: string; value: { checkRef: string; applicantRef: string; status: string } }>;
  checkResult(i: { checkRef: string }): Promise<{ provenance: string; value: { status: 'IN_PROGRESS' | 'COMPLETE'; recommendation?: 'CLEAR' | 'REVIEW' | 'REJECT'; decisionRequired: true } }>;
};
const PERSON_REF = /^[A-Za-z0-9_.:-]{2,128}$/;
const FORMS = ['INDIVIDUAL_PRACTITIONER', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLC', 'JOINT_STOCK', 'NON_PROFIT', 'GOVERNMENT', 'OTHER'];
/** Owners at or above this share need their own KYC before KYB is ready for review. */
export const KYB_OWNER_KYC_THRESHOLD = 25;

/**
 * OB-10: KYC and KYB of provider applications on the provider ports, mock adapters only (real vendors stay blocked by the provider-layer approval, OB-39).
 * NOTHING HERE APPROVES ANYONE: a KYC result is a recommendation that can only ADD a risk signal (REVIEW or REJECT); a person still verifies the tasks.
 * KYC needs the wiring switch KX_WIRE_KYC_IDENTITY (ADR-023: 403 WIRING_OFF while it is off) and the provider family. Names go to the port only and are
 * never stored; the record keeps the vendor check reference and the recommendation.
 */
@Injectable()
export class ProviderKycKybService {
  constructor(private readonly prisma: PrismaService, private readonly applications: ProviderApplicationsService, @Optional() @Inject(ProvidersService) private readonly providers?: ProvidersService) {}

  private audit(actor: string, action: string, id: string, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({ data: { actor, action: `provider_application.${action}`, resource: 'ProviderApplication', resourceId: id, metadata: metadata as Prisma.InputJsonValue } }).catch(() => undefined);
  }

  /** KYB capture: legal form, evidence references and beneficial owners (person references and shares). Replaces the previous capture; history is the audit. */
  async recordKyb(actor: string, id: string, b: { legalForm?: unknown; commercialRegistrationEvidenceRef?: unknown; taxCardEvidenceRef?: unknown; beneficialOwners?: unknown }) {
    const app = await this.applications.get(id);
    const legalForm = String(b.legalForm ?? '');
    if (!FORMS.includes(legalForm)) throw badRequest('INVALID_LEGAL_FORM', `legalForm: one of ${FORMS.join(', ')}`);
    const ref = (v: unknown) => (typeof v === 'string' && v.trim().length >= 5 ? v.trim().slice(0, 200) : null);
    const crEvidence = ref(b.commercialRegistrationEvidenceRef);
    if (!crEvidence && app.organizationType !== 'INDEPENDENT_PROFESSIONAL') throw badRequest('COMMERCIAL_REGISTRATION_REQUIRED', 'The commercial registration evidence is required for an organisation');
    const owners = Array.isArray(b.beneficialOwners) ? b.beneficialOwners : [];
    if (!owners.length || owners.length > 50) throw badRequest('BENEFICIAL_OWNERS_REQUIRED', 'List the beneficial owners (1 to 50)');
    const clean = owners.map((o) => ({ personRef: String((o as { personRef?: unknown })?.personRef ?? ''), sharePercent: Number((o as { sharePercent?: unknown })?.sharePercent) }));
    if (clean.some((o) => !PERSON_REF.test(o.personRef) || !Number.isFinite(o.sharePercent) || o.sharePercent < 0 || o.sharePercent > 100)) throw badRequest('INVALID_BENEFICIAL_OWNER', 'Each owner needs a person reference and a share from 0 to 100');
    if (new Set(clean.map((o) => o.personRef)).size !== clean.length) throw badRequest('DUPLICATE_BENEFICIAL_OWNER', 'An owner is listed twice');
    const total = clean.reduce((a, o) => a + o.sharePercent, 0);
    if (total > 100.0001) throw badRequest('SHARES_OVER_100', 'Owner shares add up to more than 100 %');
    const data = { legalForm, commercialRegistrationEvidenceRef: crEvidence, taxCardEvidenceRef: ref(b.taxCardEvidenceRef), taxCardIsDocumentOnly: true, beneficialOwners: clean, sharesTotal: total };
    await this.prisma.providerVerificationCheck.deleteMany({ where: { applicationId: id, kind: 'KYB' } });
    await this.prisma.providerVerificationCheck.create({ data: { id: newId('pvc'), applicationId: id, kind: 'KYB', subjectRef: app.orgRef, status: 'CAPTURED', data: data as Prisma.InputJsonValue, createdBy: actor } });
    await this.audit(actor, 'kyb_recorded', id, { legalForm, owners: clean.length, sharesTotal: total });
    return this.view(id);
  }

  /** Starts a KYC check of one person through the kyc_identity port (mock unless the provider layer is approved for real). */
  async startKyc(actor: string, id: string, b: { personRef?: unknown; givenName?: unknown; familyName?: unknown }) {
    if (process.env.KX_WIRE_KYC_IDENTITY !== 'true' || !this.providers) throw forbidden('WIRING_OFF', 'Automated identity checks are not enabled');
    await this.applications.get(id);
    const personRef = String(b.personRef ?? ''); const givenName = String(b.givenName ?? '').trim(); const familyName = String(b.familyName ?? '').trim();
    if (!PERSON_REF.test(personRef) || !givenName || !familyName || givenName.length > 100 || familyName.length > 100) throw badRequest('INVALID_KYC_SUBJECT', 'personRef, givenName and familyName are required');
    const port = (await this.providers.port<never>('kyc_identity', { tenantId: 'platform', actor })) as unknown as KycPort;
    const r = await port.startCheck({ idempotencyKey: `kyc-${id}-${personRef}-${randomUUID()}`, subjectRef: personRef, givenName, familyName });
    const row = await this.prisma.providerVerificationCheck.create({ data: { id: newId('pvc'), applicationId: id, kind: 'KYC', subjectRef: personRef, status: 'PENDING', provenance: String(r.provenance), checkRef: r.value.checkRef, createdBy: actor } });
    await this.audit(actor, 'kyc_started', id, { checkId: row.id, provenance: r.provenance });
    return this.view(id);
  }

  /** Reads the vendor result; a REVIEW or REJECT recommendation adds a Kiorly risk signal (manual review); CLEAR changes nothing (still not a verification). */
  async refreshKyc(actor: string, id: string, checkId: string) {
    if (process.env.KX_WIRE_KYC_IDENTITY !== 'true' || !this.providers) throw forbidden('WIRING_OFF', 'Automated identity checks are not enabled');
    const row = await this.prisma.providerVerificationCheck.findFirst({ where: { id: checkId, applicationId: id, kind: 'KYC' } });
    if (!row) throw notFound('CHECK_NOT_FOUND', 'KYC check not found');
    if (row.status === 'COMPLETE') return this.view(id);
    const port = (await this.providers.port<never>('kyc_identity', { tenantId: 'platform', actor })) as unknown as KycPort;
    const r = await port.checkResult({ checkRef: row.checkRef! });
    if (r.value.status !== 'COMPLETE') return this.view(id);
    const rec = r.value.recommendation ?? 'REVIEW';
    await this.prisma.providerVerificationCheck.update({ where: { id: row.id }, data: { status: 'COMPLETE', recommendation: rec, provenance: String(r.provenance) } });
    if (rec !== 'CLEAR') {
      const app = await this.applications.get(id);
      const current = app.riskSignals ?? [];
      await this.applications.command('system', id, { type: 'RISK', source: 'KIORLY', riskSignals: [...new Set([...current, `KYC_${rec}`])] }, `kyc:${row.id}:${rec}`);
    }
    await this.audit(actor, 'kyc_result', id, { checkId: row.id, recommendation: rec, provenance: r.provenance });
    return this.view(id);
  }

  /** KYC and KYB state of the application: owners at or above the threshold without a completed KYC are listed. */
  async view(id: string) {
    const rows = await this.prisma.providerVerificationCheck.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'asc' } });
    const kyb = rows.find((r) => r.kind === 'KYB');
    const kyc = rows.filter((r) => r.kind === 'KYC').map((r) => ({ checkId: r.id, personRef: r.subjectRef, status: r.status, recommendation: r.recommendation, provenance: r.provenance, decisionRequired: true as const }));
    const owners = ((kyb?.data as { beneficialOwners?: Array<{ personRef: string; sharePercent: number }> } | undefined)?.beneficialOwners ?? []);
    const ownersNeedingKyc = owners.filter((o) => o.sharePercent >= KYB_OWNER_KYC_THRESHOLD && !kyc.some((k) => k.personRef === o.personRef && k.status === 'COMPLETE')).map((o) => o.personRef);
    return { applicationId: id, kyb: kyb ? { ...(kyb.data as object), status: ownersNeedingKyc.length ? 'OWNER_KYC_PENDING' : 'READY_FOR_REVIEW' } : null, kyc, ownersNeedingKyc, decisionRequired: true as const };
  }
}
