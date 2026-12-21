import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { providerOnboardingWorkflow } from '@kiorly/engines';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { Prisma, type ProvisioningRun } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderApplicationsService, deploymentVerificationMode } from '../provider-applications/provider-applications-public';
import { ProviderOpsHooks, ProviderOpsService } from '../provider-ops/provider-ops-public';
import { MockProvisioningPort, PROVISIONING_PORT, StepError, type Fault, type ProvisioningPort, type StepContext } from './ports';
import { stepsFor, templateFor, templateHash, TEMPLATES, type Mode, type Port } from './templates';

type Rec = providerOnboardingWorkflow.OnboardingRecord;
export const PROVISIONING_FLAG = 'kiorly.provider_provisioning';
const MAX_STEP_ATTEMPTS = 3;
const ACTIVE = ['PENDING', 'RUNNING', 'FAILED_RETRYABLE', 'COMPENSATING'];

/**
 * OB-21 provisioning orchestration. An application in PROVISIONING gets one run per vertical from that vertical's versioned template. Every step is
 * idempotent (the product port answers the same ref for the same key) and recorded; a retryable failure stops the run where it is and a retry resumes
 * at that step; a non-retryable failure (or retries exhausted) compensates every done step of EVERY run of the application in reverse order, so no tenant
 * is left half-built, records STEP_FAILED / COMPENSATED in the engine (the application waits in manual review) and opens a PROVISIONING_FAILURE case in
 * the ops centre. When all runs succeed the engine records workspaceProvisioned and the application moves on to readiness.
 */
@Injectable()
export class ProvisioningService implements OnModuleInit {
  private readonly log = new Logger('provisioning'); // ids and codes only
  constructor(private readonly prisma: PrismaService, private readonly apps: ProviderApplicationsService, private readonly ops: ProviderOpsService, private readonly hooks: ProviderOpsHooks,
    private readonly flags: FlagsService, @Inject(PROVISIONING_PORT) private readonly port: ProvisioningPort) {}

  onModuleInit() { this.hooks.registerProvisioningRetry((actor, applicationId) => this.retry(actor, applicationId)); }
  assertOn() { return this.flags.assertEnabled(PROVISIONING_FLAG); }

  templates() { return TEMPLATES.map((t) => ({ ...t, hash: templateHash(t) })); }

  private async record(id: string): Promise<Rec> {
    const r = await this.prisma.providerApplication.findUnique({ where: { id }, select: { record: true } });
    if (!r) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
    return r.record as unknown as Rec;
  }
  private audit(actor: string, action: string, id: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action: `provisioning.${action}`, resource: 'ProvisioningRun', resourceId: id, metadata: metadata as Prisma.InputJsonValue } }).catch(() => undefined);
  }

  /**
   * Starts (or answers) provisioning for an application in PROVISIONING. Idempotent: an active run per vertical is reused, a finished attempt is not
   * repeated. `simulate` arms a fault in the MOCK port for FIXTURE deployments only (tests and demos); PRODUCTION refuses it.
   */
  async start(actor: string, applicationId: string, o: { simulate?: Fault & { vertical?: string }; enterpriseId?: string } = {}) {
    const rec = await this.record(applicationId);
    if (rec.status !== 'PROVISIONING') throw conflict('APPLICATION_NOT_IN_PROVISIONING', 'Provisioning starts when the application is in PROVISIONING', { status: rec.status });
    if (o.simulate) {
      if (deploymentVerificationMode() === 'PRODUCTION' || !(this.port instanceof MockProvisioningPort)) throw forbidden('SIMULATION_NOT_ALLOWED', 'Faults can only be simulated on the mock port outside production');
      this.port.arm(applicationId, o.simulate.vertical ?? rec.verticals[0]!, { step: o.simulate.step, mode: o.simulate.mode, times: o.simulate.times });
    }
    const last = await this.maxAttempt(applicationId); // a new attempt only after the last one was compensated
    const attempt = last && (await this.prisma.provisioningRun.count({ where: { applicationId, attempt: last, status: 'COMPENSATED' } })) ? last + 1 : Math.max(last, 1);
    const runs: ProvisioningRun[] = [];
    for (const vertical of rec.verticals) runs.push(await this.runFor(actor, rec, vertical, attempt, o.enterpriseId));
    return this.drive(actor, rec, runs);
  }
  private async maxAttempt(applicationId: string) { return (await this.prisma.provisioningRun.aggregate({ where: { applicationId }, _max: { attempt: true } }))._max.attempt ?? 0; }

  private async runFor(actor: string, rec: Rec, vertical: string, attempt: number, enterpriseId?: string) {
    const active = await this.prisma.provisioningRun.findFirst({ where: { applicationId: rec.applicationId, vertical, status: { in: ACTIVE } } });
    if (active) return active;
    const done = await this.prisma.provisioningRun.findFirst({ where: { applicationId: rec.applicationId, vertical, status: 'SUCCEEDED', attempt } });
    if (done) return done;
    const t = templateFor(vertical);
    if (!t) throw badRequest('NO_TEMPLATE', `There is no provisioning template for ${vertical}`);
    const id = newId('prv'); const key = `${rec.applicationId}:${vertical}:a${attempt}`;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const run = await tx.provisioningRun.create({ data: { id, idempotencyKey: key, applicationId: rec.applicationId, orgRef: rec.orgRef, vertical, templateKey: t.vertical, templateVersion: t.version, templateHash: templateHash(t), attempt, enterpriseId: enterpriseId ?? null, createdBy: actor } });
        for (const s of stepsFor(t, rec.operatingMode as Mode)) await tx.provisioningStep.create({ data: { runId: id, key: s.key, ord: s.ord, status: s.applies ? 'PENDING' : 'SKIPPED' } });
        return run;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return (await this.prisma.provisioningRun.findFirst({ where: { OR: [{ idempotencyKey: key }, { applicationId: rec.applicationId, vertical, status: { in: ACTIVE } }] } }))!;
      throw e;
    }
  }

  /** Executes the runs of an application; on a fatal failure compensates all of them; on success records the engine facts and moves on. */
  private async drive(actor: string, rec: Rec, runs: ProvisioningRun[]) {
    let fatal: { run: ProvisioningRun; code: string } | null = null; let retryable = false;
    for (const run of runs) {
      if (run.status === 'SUCCEEDED' || run.status === 'RUNNING') continue;
      if (run.status === 'COMPENSATING') { fatal = { run, code: run.errorCode ?? 'COMPENSATION_PENDING' }; break; }
      const r = await this.execute(actor, run, rec);
      if (r === 'FATAL') { fatal = { run, code: (await this.prisma.provisioningRun.findUnique({ where: { id: run.id } }))!.errorCode ?? 'STEP_FAILED' }; break; }
      if (r === 'RETRYABLE') retryable = true;
    }
    if (fatal) return this.compensateAll(actor, rec.applicationId, fatal.code);
    const ids = runs.map((r) => r.id);
    if (retryable) return { status: 'FAILED_RETRYABLE', runIds: ids };
    // another driver may still hold a run: whoever sees every run SUCCEEDED records the result (the engine commands below are idempotent)
    const now = await this.prisma.provisioningRun.findMany({ where: { id: { in: ids } }, select: { status: true } });
    if (now.some((r) => r.status !== 'SUCCEEDED')) return { status: now.some((r) => r.status === 'COMPENSATING' || r.status === 'COMPENSATED') ? 'COMPENSATING' : 'RUNNING', runIds: ids };
    // every run succeeded: the engine records the workspace and the application continues to readiness
    await this.apps.command(actor, rec.applicationId, { type: 'FACT', facts: { workspaceProvisioned: true }, source: 'KIORLY' }, `prov:${rec.applicationId}:facts:${ids.join(',')}`);
    for (const to of ['CONFIGURATION_IN_PROGRESS', 'AWAITING_READINESS'] as const) {
      const cur = await this.record(rec.applicationId);
      if (cur.status === to || cur.status === 'AWAITING_READINESS') continue;
      await this.apps.command(actor, rec.applicationId, { type: 'TRANSITION', to, reason: 'provisioning succeeded' }, `prov:${rec.applicationId}:${to}:${ids.join(',')}`);
    }
    await this.audit(actor, 'application_provisioned', rec.applicationId, { runIds: ids });
    return { status: 'SUCCEEDED', runIds: ids };
  }

  private ctx(run: ProvisioningRun, rec: Rec, step: string): StepContext {
    return { runId: run.id, applicationId: run.applicationId, orgRef: run.orgRef, vertical: run.vertical, operatingMode: rec.operatingMode, idempotencyKey: `${run.idempotencyKey}:${step}` };
  }

  /** Runs the pending steps of one run in order. Returns OK, RETRYABLE (stopped; a retry resumes here) or FATAL (the caller compensates). */
  private async execute(actor: string, run: ProvisioningRun, rec: Rec): Promise<'OK' | 'RETRYABLE' | 'FATAL' | 'BUSY'> {
    const t = templateFor(run.templateKey, run.templateVersion)!; // pinned version
    // one driver per run: the claim is a compare-and-set on the status, so parallel starts never run a step twice
    const claim = await this.prisma.provisioningRun.updateMany({ where: { id: run.id, status: { in: ['PENDING', 'FAILED_RETRYABLE'] } }, data: { status: 'RUNNING', errorCode: null } });
    if (claim.count !== 1) return 'BUSY';
    const steps = await this.prisma.provisioningStep.findMany({ where: { runId: run.id }, orderBy: { ord: 'asc' } });
    for (const s of steps) {
      if (s.status === 'DONE' || s.status === 'SKIPPED') continue;
      const def = t.steps.find((x) => x.key === s.key)!;
      const attempts = s.attempts + 1;
      await this.prisma.provisioningStep.update({ where: { id: s.id }, data: { attempts, startedAt: s.startedAt ?? new Date(), status: 'PENDING', lastError: null } });
      try {
        const { ref } = await this.port.apply(def.port, s.key, this.ctx(run, rec, s.key));
        await this.prisma.provisioningStep.update({ where: { id: s.id }, data: { status: 'DONE', externalRef: ref, finishedAt: new Date() } });
      } catch (e) {
        const code = e instanceof StepError ? e.code : 'STEP_ERROR';
        const retry = e instanceof StepError && e.retryable && attempts < MAX_STEP_ATTEMPTS;
        await this.prisma.provisioningStep.update({ where: { id: s.id }, data: { status: 'FAILED', lastError: code } });
        await this.prisma.provisioningRun.update({ where: { id: run.id }, data: { status: retry ? 'FAILED_RETRYABLE' : 'COMPENSATING', errorCode: `${s.key}:${code}` } });
        await this.audit(actor, retry ? 'step_failed_retryable' : 'step_failed', run.id, { step: s.key, code, attempts });
        this.log.warn(`run=${run.id} step=${s.key} ${code} attempt=${attempts} ${retry ? 'retryable' : 'fatal'}`);
        return retry ? 'RETRYABLE' : 'FATAL';
      }
    }
    await this.prisma.provisioningRun.update({ where: { id: run.id }, data: { status: 'SUCCEEDED', finishedAt: new Date() } });
    await this.audit(actor, 'run_succeeded', run.id, { applicationId: run.applicationId, vertical: run.vertical });
    return 'OK';
  }

  /**
   * Compensation: every DONE step of every run of the application, newest run first and each run in reverse order. The engine first records the pending
   * compensations (STEP_FAILED moves the application to manual review), then each acknowledged one (COMPENSATED). A compensation that fails stays
   * pending (the engine refuses to restart provisioning while any is pending) and the ops case shows it; RETRY_PROVISIONING tries it again.
   */
  private async compensateAll(actor: string, applicationId: string, code: string, o: { retry?: boolean } = {}) {
    const runs = await this.prisma.provisioningRun.findMany({ where: { applicationId, status: { in: [...ACTIVE, 'SUCCEEDED'] } }, orderBy: { createdAt: 'desc' } });
    const rec = await this.record(applicationId);
    const done = await this.prisma.provisioningStep.findMany({ where: { runId: { in: runs.map((r) => r.id) }, status: 'DONE' } });
    const names = done.map((s) => `${runs.find((r) => r.id === s.runId)!.vertical}:${s.key}`);
    if (rec.status === 'PROVISIONING' || rec.status === 'CONFIGURATION_IN_PROGRESS') {
      await this.apps.command(actor, applicationId, { type: 'STEP_FAILED', step: 'PROVISIONING', compensations: names, reason: code.slice(0, 120) }, `prov:${applicationId}:failed:${runs.map((r) => r.id).join(',')}`);
    }
    let failed = 0;
    for (const run of runs) {
      await this.prisma.provisioningRun.update({ where: { id: run.id }, data: { status: 'COMPENSATING', errorCode: run.errorCode ?? code } });
      const t = templateFor(run.templateKey, run.templateVersion)!;
      const steps = (await this.prisma.provisioningStep.findMany({ where: { runId: run.id, status: 'DONE' }, orderBy: { ord: 'desc' } }));
      for (const s of steps) {
        const def = t.steps.find((x) => x.key === s.key)!;
        try {
          await this.port.compensate(def.port as Port, s.key, s.externalRef!, this.ctx(run, rec, s.key));
          await this.prisma.provisioningStep.update({ where: { id: s.id }, data: { status: 'COMPENSATED', finishedAt: new Date() } });
          await this.apps.command(actor, applicationId, { type: 'COMPENSATED', compensation: `${run.vertical}:${s.key}` }, `prov:${run.id}:${s.key}:compensated`);
        } catch (e) {
          failed++;
          await this.prisma.provisioningStep.update({ where: { id: s.id }, data: { lastError: e instanceof StepError ? e.code : 'COMPENSATION_ERROR' } });
          this.log.warn(`run=${run.id} step=${s.key} compensation failed`);
        }
      }
      const left = await this.prisma.provisioningStep.count({ where: { runId: run.id, status: 'DONE' } });
      if (!left) await this.prisma.provisioningRun.update({ where: { id: run.id }, data: { status: 'COMPENSATED', finishedAt: new Date() } });
      await this.audit(actor, left ? 'compensation_incomplete' : 'run_compensated', run.id, { left });
    }
    if (!o.retry || failed) await this.ops.openSystemCase(actor, applicationId, 'PROVISIONING_FAILURE', '', [`PROVISIONING_FAILED:${code}`, ...(failed ? ['COMPENSATION_INCOMPLETE'] : [])], 'PROVISIONING').catch((e) => this.log.warn(`ops case: ${(e as Error).message}`));
    return { status: failed ? 'COMPENSATION_INCOMPLETE' : 'COMPENSATED', runIds: runs.map((r) => r.id) };
  }

  /**
   * Recovery (also the ops centre's RETRY_PROVISIONING): finishes pending compensations first; resumes runs that stopped on a retryable failure; after a
   * compensated failure brings the application back to PROVISIONING (manual review, agreement, provisioning: the engine's path) and starts a new attempt.
   */
  async retry(actor: string, applicationId: string) {
    // a run whose driver died (process restart) stays RUNNING; after 10 minutes without progress the retry takes it over at its next pending step
    await this.prisma.provisioningRun.updateMany({ where: { applicationId, status: 'RUNNING', updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } }, data: { status: 'FAILED_RETRYABLE', errorCode: 'STALE_RUN' } });
    const compensating = await this.prisma.provisioningRun.count({ where: { applicationId, status: 'COMPENSATING' } });
    if (compensating) {
      const r = await this.compensateAll(actor, applicationId, 'RETRY_COMPENSATION', { retry: true });
      if (r.status !== 'COMPENSATED') return r;
    }
    const rec = await this.record(applicationId);
    if (rec.pendingCompensations.length) throw conflict('COMPENSATIONS_PENDING', 'Compensations are still pending', { pending: rec.pendingCompensations });
    if (rec.status === 'PROVISIONING') {
      const runs = await this.prisma.provisioningRun.findMany({ where: { applicationId, status: { in: ACTIVE } } });
      if (runs.length) return this.drive(actor, rec, runs);
      return this.start(actor, applicationId);
    }
    if (rec.status === 'AWAITING_MANUAL_REVIEW') {
      const n = await this.maxAttempt(applicationId);
      for (const to of ['AWAITING_AGREEMENT', 'PROVISIONING'] as const) await this.apps.command(actor, applicationId, { type: 'TRANSITION', to, reason: 'provisioning retry' }, `prov:${applicationId}:retry:a${n}:${to}`);
      return this.start(actor, applicationId);
    }
    throw conflict('APPLICATION_NOT_IN_PROVISIONING', 'Nothing to retry for this application', { status: rec.status });
  }

  // ───────── observability ─────────
  async runs(q: { applicationId?: string; status?: string; enterpriseId?: string }) {
    const rows = await this.prisma.provisioningRun.findMany({ where: { ...(q.applicationId ? { applicationId: q.applicationId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.enterpriseId ? { enterpriseId: q.enterpriseId } : {}) }, orderBy: { createdAt: 'desc' }, take: 200 });
    const steps = await this.prisma.provisioningStep.findMany({ where: { runId: { in: rows.map((r) => r.id) } }, orderBy: { ord: 'asc' } });
    return rows.map((r) => this.view(r, steps.filter((s) => s.runId === r.id)));
  }
  async run(id: string) {
    const r = await this.prisma.provisioningRun.findUnique({ where: { id } });
    if (!r) throw notFound('RUN_NOT_FOUND', 'Provisioning run not found');
    return this.view(r, await this.prisma.provisioningStep.findMany({ where: { runId: id }, orderBy: { ord: 'asc' } }));
  }
  async metrics() {
    const by = await this.prisma.provisioningRun.groupBy({ by: ['status'], _count: true });
    const failedSteps = await this.prisma.provisioningStep.groupBy({ by: ['key', 'lastError'], where: { lastError: { not: null } }, _count: true });
    return { runsByStatus: Object.fromEntries(by.map((b) => [b.status, b._count])), failingSteps: failedSteps.map((f) => ({ step: f.key, code: f.lastError, count: f._count })).sort((a, b) => b.count - a.count).slice(0, 20), port: this.port.mode };
  }
  private view(r: ProvisioningRun, steps: Array<{ key: string; ord: number; status: string; externalRef: string | null; attempts: number; lastError: string | null; startedAt: Date | null; finishedAt: Date | null }>) {
    return {
      id: r.id, applicationId: r.applicationId, orgRef: r.orgRef, vertical: r.vertical, template: { key: r.templateKey, version: r.templateVersion, hash: r.templateHash }, status: r.status, attempt: r.attempt,
      errorCode: r.errorCode, enterpriseId: r.enterpriseId, createdAt: r.createdAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
      steps: steps.map((s) => ({ key: s.key, ord: s.ord, status: s.status, externalRef: s.externalRef, attempts: s.attempts, lastError: s.lastError, startedAt: s.startedAt?.toISOString() ?? null, finishedAt: s.finishedAt?.toISOString() ?? null })),
    };
  }
}

