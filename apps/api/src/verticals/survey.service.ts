import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { readSurveyToken, signKiorlyRequest, verifySurveyToken, type SurveyClaims } from '@kiorly/contracts';
import { cfg } from '@kiorly/platform/common/config';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { ApiError, badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { outboundFetch } from '@kiorly/platform/common/outbound-http';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { VERTICAL_API_PATH } from './verticals-http.adapter';

const MARKET = 'EG';
const MAX_ATTEMPTS = 12;
type Claims = SurveyClaims & { expiresAt: Date };
type Target = { base: string; clientKey: string; clientSecret: string };

/**
 * Contracts 1.63.0: the shared Kiorly survey page behind review-invitation links (flag kiorly.survey_page). A product signs a self-contained `sv1` token with the secret it
 * already uses for its webhooks to Kiorly; Kiorly verifies it (current secret), shows the organisation's public name and a 0-10 score with an optional comment, records one
 * answer per survey and sends it to the product (POST /vertical/v1/surveys/{surveyRef}/responses, signed like every verticals call). The comment is held encrypted only until the
 * product has it, then cleared; nothing identifies the patient on Kiorly's side. VERTICALS_MODE=mock records delivery in memory (`delivered`) instead of calling a product.
 */
@Injectable()
export class SurveyService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('survey');
  private timer?: NodeJS.Timeout;
  /** Mock mode: what would have been sent to the product (tests). */
  readonly delivered: { surveyRef: string; orgRef: string; body: Record<string, unknown> }[] = [];
  /** Mock mode: make the product refuse or fail (tests). */
  mockFail: null | 'DOWN' | 'ALREADY_ANSWERED' = null;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly partners: PartnerRegistry, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  onModuleInit() { if (cfg().jobsEnabled) this.timer = setInterval(() => void this.retryPending().catch((e) => this.log.warn(`retry: ${(e as Error).message}`)), 10 * 60_000); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private kindOf(p: string): 'DENTAL' | 'RADIOLOGY' | 'PHARMACY' | null { return p === 'DENTAL' || p === 'RADIOLOGY' || p === 'PHARMACY' ? p : null; }
  /** The secret that verifies the token and the target that receives the answer, both from the client key in the token. */
  private async resolve(c: Pick<Claims, 'product' | 'clientKey'>): Promise<{ secret: string; target: Target } | null> {
    const kind = this.kindOf(c.product);
    if (!kind) {
      const k = cfg();
      if (c.clientKey !== k.kiorlyClientKey) return null;
      const origin = (() => { try { return new URL(k.kiorlyBaseUrl).origin; } catch { return ''; } })();
      return { secret: k.kiorlyWebhookSecret, target: { base: `${origin}${VERTICAL_API_PATH}`, clientKey: k.kiorlyClientKey, clientSecret: k.kiorlyClientSecret } };
    }
    const a = await this.partners.webhookAuth(kind, c.clientKey);
    if (!a?.registrationId) return null; // a registered key only (no env defaults)
    const reg = await this.marketOwned.partnerRegistration.findUnique({ where: { id: a.registrationId } });
    if (!reg?.active) return null;
    return { secret: a.secret, target: { base: `${reg.baseUrl.replace(/\/+$/, '')}${VERTICAL_API_PATH}`, clientKey: reg.clientKey, clientSecret: decryptField(reg.clientSecretEnc) } };
  }
  private async check(token: string): Promise<{ c: Claims; target: Target }> {
    await this.flags.assertEnabled('kiorly.survey_page', { market: MARKET });
    return this.verify(token);
  }
  /**
   * 1.64.0 patient feedback engine: verify a product's sv1 link without the survey-page flag (the review form has its own flag, kiorly.patient_feedback).
   * 404 SURVEY_INVALID / 410 SURVEY_EXPIRED exactly like the survey page.
   */
  async verify(token: string): Promise<{ c: Claims; target: Target }> {
    const raw = readSurveyToken(token);
    const r = raw ? await this.resolve(raw) : null;
    const v = r ? verifySurveyToken(token, [r.secret]) : { ok: false as const, reason: 'INVALID' as const };
    if (!v.ok) throw v.reason === 'EXPIRED' ? new ApiError(410, 'SURVEY_EXPIRED', 'This survey has closed') : notFound('SURVEY_INVALID', 'This survey link is not valid');
    return { c: v.claims, target: r!.target };
  }
  private row(c: Claims) { return this.prisma.surveyResponse.findUnique({ where: { clientKey_orgRef_surveyRef: { clientKey: c.clientKey, orgRef: c.orgRef, surveyRef: c.surveyRef } } }); }

  async view(token: string) {
    const { c } = await this.check(token);
    return { orgName: (await this.displayName(c)).en, product: c.product, locale: c.locale ?? null, answered: !!(await this.row(c)), expiresAt: c.expiresAt.toISOString() };
  }

  async answer(token: string, b: { nps: unknown; comment?: unknown }) {
    const { c, target } = await this.check(token);
    if (!Number.isInteger(b.nps) || (b.nps as number) < 0 || (b.nps as number) > 10) throw badRequest('NPS_INVALID', 'Pick a score from 0 to 10');
    const comment = typeof b.comment === 'string' ? b.comment.trim().slice(0, 1000) : '';
    const id = newId('kx_sr_');
    const r = await this.prisma.surveyResponse.createMany({ skipDuplicates: true, data: [{ id, product: c.product, clientKey: c.clientKey, orgRef: c.orgRef, surveyRef: c.surveyRef, nps: b.nps as number, commentEnc: comment ? encryptField(comment) : null }] });
    if (!r.count) throw conflict('ALREADY_ANSWERED', 'This survey was already answered. Thank you.');
    await this.deliver(id, target).catch(() => undefined); // never fails the patient's answer; retried by the job
    return { status: 'RECORDED' };
  }

  /**
   * 1.64.0: the review form answered a product's survey link. The 0-10 "would recommend" answer (and the published, personal-data-free comment) goes to the product
   * exactly like a survey-page answer, so the product's own NPS keeps working while the patient is asked once. Returns the response id, or null when this survey
   * was already answered (the review is still recorded).
   */
  async recordFromReview(token: string, nps: number, comment?: string): Promise<string | null> {
    const { c, target } = await this.verify(token);
    const id = newId('kx_sr_');
    const text = (comment ?? '').trim().slice(0, 1000);
    const r = await this.prisma.surveyResponse.createMany({ skipDuplicates: true, data: [{ id, product: c.product, clientKey: c.clientKey, orgRef: c.orgRef, surveyRef: c.surveyRef, nps, commentEnc: text ? encryptField(text) : null }] });
    if (!r.count) return null;
    await this.deliver(id, target).catch(() => undefined);
    return id;
  }
  /**
   * Contracts 1.68.0: orgName is optional in sv1 claims (long Arabic names). The name shown is the claim, else the listing named by providerRef (Clinic listing, lab,
   * imaging centre), else the partner registration's name, else the Clinic organisation's clinic name, else null (the page then says "your provider").
   */
  async displayName(c: Pick<Claims, 'orgName' | 'providerRef' | 'clientKey' | 'orgRef'>): Promise<{ en: string | null; ar: string | null }> {
    if (c.orgName) return { en: c.orgName, ar: c.orgName };
    if (c.providerRef) {
      const p = await this.prisma.provider.findUnique({ where: { id: c.providerRef }, select: { nameEn: true, nameAr: true } });
      if (p && (p.nameEn || p.nameAr)) return { en: p.nameEn ?? p.nameAr, ar: p.nameAr ?? p.nameEn };
      const lab = await this.prisma.labFacilityRecord.findUnique({ where: { labId: c.providerRef }, select: { name: true } });
      if (lab?.name) return { en: lab.name, ar: lab.name };
      const img = await this.prisma.imagingFacilityRecord.findUnique({ where: { facilityId: c.providerRef }, select: { name: true, nameAr: true } });
      if (img) return { en: img.name, ar: img.nameAr ?? img.name };
    }
    const reg = await this.marketOwned.partnerRegistration.findFirst({ where: { clientKey: c.clientKey }, select: { name: true } });
    if (reg?.name) return { en: reg.name, ar: reg.name };
    const clinic = await this.prisma.provider.findFirst({ where: { tenantId: c.orgRef }, select: { clinicNameEn: true, clinicNameAr: true } });
    if (clinic && (clinic.clinicNameEn || clinic.clinicNameAr)) return { en: clinic.clinicNameEn ?? clinic.clinicNameAr, ar: clinic.clinicNameAr ?? clinic.clinicNameEn };
    return { en: null, ar: null };
  }
  /** Was this product survey already answered (on the survey page or the review form)? */
  async answeredFor(c: Pick<Claims, 'clientKey' | 'orgRef' | 'surveyRef'>) { return !!(await this.prisma.surveyResponse.findUnique({ where: { clientKey_orgRef_surveyRef: { clientKey: c.clientKey, orgRef: c.orgRef, surveyRef: c.surveyRef } } })); }

  /** Sends one stored answer to the product; on success the comment is cleared. Idempotent on the response id at the product. */
  async deliver(id: string, target?: Target): Promise<boolean> {
    const row = await this.prisma.surveyResponse.findUnique({ where: { id } });
    if (!row || row.deliveredAt) return true;
    const body = { responseId: row.id, nps: row.nps, ...(row.commentEnc ? { comment: decryptField(row.commentEnc) } : {}), answeredAt: row.answeredAt.toISOString() };
    let outcome: 'OK' | 'GONE' | 'RETRY' = 'RETRY'; let error = '';
    if (process.env.VERTICALS_MODE !== 'real') {
      if (this.mockFail === 'DOWN') error = 'mock: product down';
      else { outcome = this.mockFail === 'ALREADY_ANSWERED' ? 'GONE' : 'OK'; if (outcome === 'OK') this.delivered.push({ surveyRef: row.surveyRef, orgRef: row.orgRef, body }); else error = 'ALREADY_ANSWERED'; }
    } else {
      const t = target ?? (await this.resolve({ product: row.product as Claims['product'], clientKey: row.clientKey }))?.target;
      if (!t || !t.base.startsWith('http')) error = 'not configured';
      else {
        const url = `${t.base}/surveys/${encodeURIComponent(row.surveyRef)}/responses`; const raw = JSON.stringify(body);
        const sig = signKiorlyRequest({ clientKey: t.clientKey, clientSecret: t.clientSecret, method: 'POST', path: new URL(url).pathname, body: raw });
        try {
          const res = await outboundFetch(url, { method: 'POST', headers: { ...sig.headers, 'content-type': 'application/json', 'x-kiorly-org-ref': row.orgRef, 'idempotency-key': row.id }, body: raw, signal: AbortSignal.timeout(8000) });
          outcome = res.ok ? 'OK' : res.status === 409 || res.status === 404 || res.status === 403 ? 'GONE' : 'RETRY'; if (!res.ok) error = `HTTP ${res.status}`;
        } catch (e) { error = (e as Error).name === 'TimeoutError' ? 'timeout' : 'network'; }
      }
    }
    if (outcome === 'RETRY') { await this.prisma.surveyResponse.update({ where: { id }, data: { attempts: { increment: 1 }, lastError: error.slice(0, 120) } }); return false; }
    // delivered, or the product refused for good (answered elsewhere, survey unknown, feature off): stop holding the comment either way
    await this.prisma.surveyResponse.update({ where: { id }, data: { deliveredAt: new Date(), commentEnc: null, lastError: outcome === 'GONE' ? error.slice(0, 120) : null } });
    return outcome === 'OK';
  }

  /** Retry undelivered answers (job, every 10 minutes); after MAX_ATTEMPTS the comment is dropped and the score stays for ops. */
  async retryPending() {
    const rows = await this.prisma.surveyResponse.findMany({ where: { deliveredAt: null, attempts: { lt: MAX_ATTEMPTS } }, take: 100, orderBy: { answeredAt: 'asc' }, select: { id: true } });
    let ok = 0; for (const r of rows) if (await this.deliver(r.id)) ok++;
    await this.prisma.surveyResponse.updateMany({ where: { deliveredAt: null, attempts: { gte: MAX_ATTEMPTS }, commentEnc: { not: null } }, data: { commentEnc: null } });
    return { tried: rows.length, delivered: ok };
  }
}
