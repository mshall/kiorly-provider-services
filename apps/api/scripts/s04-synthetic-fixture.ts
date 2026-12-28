/**
 * Q-447 (V22.5-D9 S04): the synthetic S04 provider fixture, for a later AUTHORISED run on a non-production deployment only.
 *
 *   npm run s04-fixture -w apps/api                 DEFAULT --status: read-only counts for the SYN- fixture organisation. Writes nothing.
 *   DEMO_SEED_ALLOWED=true KIORLY_ENV=demo npm run s04-fixture -w apps/api -- --ensure
 *                                                   creates or reuses the SYN- application and stops when its tasks wait for a PERSON decision.
 *   DEMO_SEED_ALLOWED=true KIORLY_ENV=demo npm run s04-fixture -w apps/api -- --reset
 *                                                   closes the open fixture application through the engine (rollback); nothing is deleted.
 *
 * The person decision (founder list F2) is never made here. --ensure and --reset refuse unless the shared demo seed guard accepts the
 * environment (DEMO_SEED_ALLOWED=true, a declared non-production KIORLY_ENV, no production-looking DATABASE_URL) and KIORLY_ENV is not
 * production-like. Output is ids, statuses and counts only.
 */
import 'reflect-metadata';
import { createPrismaClient } from '@kiorly/platform/prisma/client-factory';
import { assertDemoSeedAllowed } from '@kiorly/platform/common/demo-seed-guard';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderApplicationsService } from '../src/provider-applications/provider-applications.service';
import { assertS04FixtureEnvironment, ensureS04SyntheticFixture, resetS04SyntheticFixture, s04SyntheticFixtureStatus } from '../src/provider-applications/s04-synthetic-fixture';

export type S04FixtureMode = 'status' | 'ensure' | 'reset';
const FLAGS: Record<string, S04FixtureMode> = { '--status': 'status', '--ensure': 'ensure', '--reset': 'reset' };

export function parseS04FixtureArgs(argv: string[]): S04FixtureMode {
  const unknown = argv.filter((a) => !(a in FLAGS));
  if (unknown.length) throw new Error(`unknown argument ${unknown[0]} (use --status, --ensure or --reset)`);
  const modes = [...new Set(argv.map((a) => FLAGS[a]!))];
  if (modes.length > 1) throw new Error('use only one of --status, --ensure, --reset');
  return modes[0] ?? 'status';
}

async function main() {
  const mode = parseS04FixtureArgs(process.argv.slice(2));
  if (mode !== 'status') { assertDemoSeedAllowed(`s04-synthetic-fixture --${mode}`); assertS04FixtureEnvironment(); }
  const prisma = createPrismaClient() as unknown as PrismaService;
  try {
    const svc = new ProviderApplicationsService(prisma);
    if (mode === 'ensure') console.log('ensure', JSON.stringify(await ensureS04SyntheticFixture(svc, prisma)));
    if (mode === 'reset') console.log('reset', JSON.stringify(await resetS04SyntheticFixture(svc, prisma)));
    console.log('status', JSON.stringify(await s04SyntheticFixtureStatus(prisma)));
  } finally { await prisma.$disconnect(); }
}
if (require.main === module) main().catch((e) => { console.error(`s04-fixture: ${(e as Error).message}`); process.exit(1); });
