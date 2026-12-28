import { providerOnboardingWorkflow } from '@kiorly/engines';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { isProductionLikeEnv } from './deployment-env';
import type { ProviderApplicationsService } from './provider-applications.service';

/**
 * Q-447 (founder directive V22.5-D9 S04): the synthetic provider of demo step S04. `ensure` drives one `SYN-` application up to the point where a
 * PERSON must decide its tasks and stops there: the decision is the founder-only interaction (founder list F2) and is never made by this code.
 * `reset` closes the open fixture application through the engine (WITHDRAWN, or a public-safe REJECTED where withdrawal is not a legal transition);
 * rows, audit entries and events stay (append-only), and the next `ensure` starts a fresh generation. Only the fixture organisation is ever read or
 * written, and FIXTURE verification mode keeps every activation gate closed, so the fixture can never activate anything.
 */
export const S04_SYNTHETIC_PREFIX = 'SYN-';
export const S04_FIXTURE_ORG_REF = 'SYN-S04-ORG-0001';
export const S04_FIXTURE_ACTOR = 'SYN-S04-fixture-operator';
export const S04_FIXTURE_APPLICATION = { orgRef: S04_FIXTURE_ORG_REF, market: 'EG', verticals: ['CLINIC'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' } as const;

const CLOSED = ['ACTIVATED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'SUSPENDED'];
type Rec = providerOnboardingWorkflow.OnboardingRecord;

export const isS04SyntheticRef = (v: unknown): v is string => typeof v === 'string' && v.startsWith(S04_SYNTHETIC_PREFIX);
export const s04EvidenceRef = (taskKey: string) => `obj://synthetic/SYN-S04/${taskKey}`;

export function assertS04FixtureEnvironment(env: NodeJS.ProcessEnv = process.env) {
  if (isProductionLikeEnv(env)) throw new Error(`S04_FIXTURE_REFUSED: KIORLY_ENV=${env.KIORLY_ENV} is production-like; the synthetic S04 fixture runs only in non-production deployments`);
}

const openFixture = (prisma: PrismaService) =>
  prisma.providerApplication.findMany({ where: { orgRef: S04_FIXTURE_ORG_REF, status: { notIn: CLOSED } }, orderBy: { createdAt: 'asc' } });

function assertFixtureRow(r: { id: string; orgRef: string; verificationMode: string }) {
  if (!isS04SyntheticRef(r.orgRef) || r.orgRef !== S04_FIXTURE_ORG_REF) throw new Error(`S04_FIXTURE_REFUSED: ${r.id} is not the synthetic fixture organisation`);
  if (r.verificationMode !== 'FIXTURE') throw new Error(`S04_FIXTURE_REFUSED: ${r.id} is in ${r.verificationMode} verification mode, the fixture only runs in FIXTURE mode`);
}

export interface S04FixtureResult { applicationId: string; generation: number; created: boolean; status: string; awaitingPersonDecision: string[] }

/** Idempotent: the open fixture application is reused; a missing one is created as the next generation. Stops before any person decision. */
export async function ensureS04SyntheticFixture(svc: ProviderApplicationsService, prisma: PrismaService): Promise<S04FixtureResult> {
  assertS04FixtureEnvironment();
  const generation = await prisma.providerApplication.count({ where: { orgRef: S04_FIXTURE_ORG_REF } });
  let [row] = await openFixture(prisma);
  let created = false;
  if (!row) {
    await svc.create(S04_FIXTURE_ACTOR, `SYN-S04-create-${generation + 1}`, { ...S04_FIXTURE_APPLICATION, verticals: [...S04_FIXTURE_APPLICATION.verticals] }, 'SYSTEM');
    [row] = await openFixture(prisma);
    created = true;
  }
  if (!row) throw new Error('S04_FIXTURE_REFUSED: the fixture application could not be read back');
  assertFixtureRow(row);
  const gen = created ? generation + 1 : generation;
  const id = row.id;
  for (const t of Object.values((row.record as unknown as Rec).tasks)) {
    if (t.evidenceRefs.length === 0 && t.status === 'REQUIRED') await svc.attachEvidence(S04_FIXTURE_ACTOR, id, t.key, s04EvidenceRef(t.key), `SYN-S04-ev-${gen}-${t.key}`, 'SYSTEM');
  }
  if (row.status === 'DRAFT') await svc.submit(S04_FIXTURE_ACTOR, id, `SYN-S04-submit-${gen}`, 'SYSTEM');
  const view = await svc.get(id);
  return { applicationId: id, generation: gen, created, status: view.status, awaitingPersonDecision: view.tasks.filter((t) => t.status === 'SUBMITTED').map((t) => t.taskKey) };
}

export interface S04ResetOutcome { applicationId: string; from: string; to: string | null; reset: boolean }

/** Closes every open fixture application through the engine (audited, evented, nothing deleted). Idempotent: nothing open answers []. */
export async function resetS04SyntheticFixture(svc: ProviderApplicationsService, prisma: PrismaService): Promise<S04ResetOutcome[]> {
  assertS04FixtureEnvironment();
  const out: S04ResetOutcome[] = [];
  for (const row of await openFixture(prisma)) {
    assertFixtureRow(row);
    const next = providerOnboardingWorkflow.WORKFLOW_V1.transitions[row.status as keyof typeof providerOnboardingWorkflow.WORKFLOW_V1.transitions] ?? [];
    if (next.includes('WITHDRAWN')) {
      await svc.command(S04_FIXTURE_ACTOR, row.id, { type: 'TRANSITION', to: 'WITHDRAWN', reason: 'SYN-S04 fixture reset' }, `SYN-S04-reset-${row.id}-${row.revision}`, 'SYSTEM');
      out.push({ applicationId: row.id, from: row.status, to: 'WITHDRAWN', reset: true });
    } else if (next.includes('REJECTED')) {
      await svc.rejectApplication(S04_FIXTURE_ACTOR, row.id, 'NOT_APPROVED', `SYN-S04-reset-${row.id}-${row.revision}`);
      out.push({ applicationId: row.id, from: row.status, to: 'REJECTED', reset: true });
    } else {
      out.push({ applicationId: row.id, from: row.status, to: null, reset: false });
    }
  }
  return out;
}

/** Read-only: counts and booleans for the fixture organisation only (no record content). */
export async function s04SyntheticFixtureStatus(prisma: PrismaService) {
  const all = await prisma.providerApplication.findMany({ where: { orgRef: S04_FIXTURE_ORG_REF }, select: { status: true, verificationMode: true, record: true } });
  const open = all.filter((r) => !CLOSED.includes(r.status));
  const tasks = open.flatMap((r) => Object.values((r.record as unknown as Rec).tasks));
  const mandatory = tasks.filter((t) => t.mandatory);
  return {
    orgRef: S04_FIXTURE_ORG_REF, generations: all.length, openApplications: open.length, openStatuses: open.map((r) => r.status),
    allFixtureMode: all.every((r) => r.verificationMode === 'FIXTURE'),
    tasksAwaitingPersonDecision: tasks.filter((t) => t.status === 'SUBMITTED').length,
    verifiedTasks: tasks.filter((t) => t.verifiedBy !== undefined).length,
    readyForPersonDecision: open.length === 1 && open[0]!.status === 'SUBMITTED' && mandatory.length > 0 && mandatory.every((t) => t.status === 'SUBMITTED'),
  };
}
