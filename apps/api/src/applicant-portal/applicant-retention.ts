import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { STORAGE, type StorageAdapter } from '@kiorly/platform/common/storage';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Retention and deletion for applicant data (OB-14, W345). The WORDING of the policy (periods, notice text) is a legal decision (NEEDS_HUMAN: counsel);
 * the mechanism is here and the periods are configuration with conservative defaults, never hard-coded in a flow:
 *   - `APPLICANT_ABANDON_DAYS` (default 90): a draft never submitted and untouched this long is closed and its documents and answers deleted.
 *   - `APPLICANT_CLOSED_RETENTION_DAYS` (default 90): a closed draft (withdrawn, rejected, expired) keeps nothing but its audit trail after this long.
 *   - Withdrawal by the applicant deletes the uploaded documents at once.
 * An application that reached ACTIVATED is a Kiorly compliance record and is never touched here. Audit rows carry ids and counts only and are kept.
 */
export const RETENTION_MIN_DAYS = 7;
const days = (raw: string | undefined, dflt: number) => { const n = Number(raw); return Number.isFinite(n) && n >= RETENTION_MIN_DAYS ? Math.floor(n) : dflt; };
export const retentionPolicy = (env: NodeJS.ProcessEnv = process.env) => ({ abandonDays: days(env.APPLICANT_ABANDON_DAYS, 90), closedRetentionDays: days(env.APPLICANT_CLOSED_RETENTION_DAYS, 90) });

/** Application statuses in which nothing has been sent to Kiorly yet. */
const NOT_SENT = ['DRAFT', 'AWAITING_SUBMISSION', 'AWAITING_DOCUMENTS'];
/** Closed for good: the applicant or Kiorly ended it. */
const ENDED = ['REJECTED', 'WITHDRAWN', 'EXPIRED'];

type Db = Pick<PrismaService, 'providerApplicantDocument' | 'providerApplicantDraft' | 'providerApplication' | 'auditLog'>;

/** Deletes every stored document of one draft (storage object first, then the row). Idempotent; returns how many documents were removed. */
export async function purgeDraftDocuments(db: Pick<Db, 'providerApplicantDocument'>, storage: StorageAdapter, draftId: string): Promise<number> {
  const docs = await db.providerApplicantDocument.findMany({ where: { draftId }, select: { id: true, storageKey: true } });
  for (const d of docs) { await storage.delete(d.storageKey); await db.providerApplicantDocument.delete({ where: { id: d.id } }); }
  return docs.length;
}

export interface RetentionResult { abandoned: number; closedPurged: number; documentsDeleted: number }

@Injectable()
export class ApplicantRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('ApplicantRetention');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, @Inject(STORAGE) private readonly storage: StorageAdapter) {}
  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.run().catch((e) => this.log.warn(`retention run failed: ${(e as Error).message}`)), 24 * 3600_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async clear(draftId: string, reason: string, close: boolean): Promise<number> {
    const deleted = await purgeDraftDocuments(this.prisma, this.storage, draftId);
    await this.prisma.providerApplicantDraft.update({ where: { id: draftId }, data: { answers: {}, ...(close ? { closedAt: new Date() } : {}) } });
    await this.prisma.providerApplicantAssist.updateMany({ where: { draftId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.prisma.auditLog.create({ data: { actor: 'system:retention', action: 'applicant.retention_purged', resource: 'ProviderApplicantDraft', resourceId: draftId, metadata: { reason, documents: deleted } } }).catch(() => undefined);
    return deleted;
  }

  /** One pass; safe to run on several instances at once (every step is idempotent). */
  async run(now = new Date(), policy = retentionPolicy()): Promise<RetentionResult> {
    const out: RetentionResult = { abandoned: 0, closedPurged: 0, documentsDeleted: 0 };
    const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
    // 1. abandoned: open, untouched, nothing sent to Kiorly
    const stale = await this.prisma.providerApplicantDraft.findMany({ where: { closedAt: null, updatedAt: { lt: ago(policy.abandonDays) } }, select: { id: true, applicationId: true }, take: 500 });
    const apps = await this.prisma.providerApplication.findMany({ where: { id: { in: stale.map((d) => d.applicationId).filter((x): x is string => !!x) } }, select: { id: true, status: true } });
    const status = new Map(apps.map((a) => [a.id, a.status]));
    for (const d of stale) {
      const s = d.applicationId ? status.get(d.applicationId) : undefined;
      if (d.applicationId && !(s && NOT_SENT.includes(s))) continue; // submitted or later: Kiorly's record, not an abandoned draft
      out.documentsDeleted += await this.clear(d.id, 'abandoned', true); out.abandoned++;
    }
    // 2. closed long enough: drop whatever is left
    const closed = await this.prisma.providerApplicantDraft.findMany({ where: { closedAt: { lt: ago(policy.closedRetentionDays) } }, select: { id: true, applicationId: true, answers: true }, take: 500 });
    const capps = await this.prisma.providerApplication.findMany({ where: { id: { in: closed.map((d) => d.applicationId).filter((x): x is string => !!x) } }, select: { id: true, status: true } });
    const cstatus = new Map(capps.map((a) => [a.id, a.status]));
    for (const d of closed) {
      const s = d.applicationId ? cstatus.get(d.applicationId) : undefined;
      if (s && !ENDED.includes(s)) continue; // closed draft of a live (for example activated) application: never purged here
      const left = await this.prisma.providerApplicantDocument.count({ where: { draftId: d.id } });
      if (!left && JSON.stringify(d.answers ?? {}) === '{}') continue;
      out.documentsDeleted += await this.clear(d.id, 'closed_retention', false); out.closedPurged++;
    }
    return out;
  }
}
