import { providerOnboardingWorkflow } from '@kiorly/engines';
import { Prisma } from '@kiorly/prisma-client';
import type { PrismaService, Tx } from '@kiorly/platform/prisma/prisma.service';

type Record_ = providerOnboardingWorkflow.OnboardingRecord;
export const verticalsKey = (v: readonly string[]) => [...v].sort().join('+');

/**
 * OB-09: the engine's OnboardingStore port over the ProviderApplication table. save() is a compare-and-set on `revision` (insert when expectedRevision is -1):
 * a stale writer gets false and the workflow reloads and re-applies its (idempotent) command, so two concurrent commands never lose each other's work.
 */
export class PrismaOnboardingStore implements providerOnboardingWorkflow.OnboardingStore {
  constructor(private readonly db: PrismaService | Tx, private readonly meta: { createdBy?: string; partnerConnectionId?: string | null } = {}) {}

  async load(applicationId: string): Promise<Record_ | null> {
    const r = await this.db.providerApplication.findUnique({ where: { id: applicationId } });
    return r ? (r.record as unknown as Record_) : null;
  }

  async save(record: Record_, expectedRevision: number): Promise<boolean> {
    const cols = { status: record.status, verificationMode: record.verificationMode, revision: record.revision, record: record as unknown as Prisma.InputJsonValue };
    if (expectedRevision === -1) {
      try {
        await this.db.providerApplication.create({ data: { id: record.applicationId, orgRef: record.orgRef, countryCode: record.countryCode, verticalsKey: verticalsKey(record.verticals), createdBy: this.meta.createdBy ?? 'system', partnerConnectionId: this.meta.partnerConnectionId ?? null, ...cols } });
        return true;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false;
        throw e;
      }
    }
    const r = await this.db.providerApplication.updateMany({ where: { id: record.applicationId, revision: expectedRevision }, data: cols });
    return r.count === 1;
  }
}
