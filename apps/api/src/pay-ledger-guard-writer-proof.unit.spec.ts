import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * AH-C2 Phase B step 5, Option B (coordinator ANSWER 20261227T1405Z; O-5 ACCEPTED 20261228T0200Z): the writer proof is a REQUIRED TEST of the guard PR that extends the
 * Provider's Pay ledger write guard from 14 to 15 tables (additive migration 20271228900001 adds `RefundDestinationChoice`).
 *
 * The guard may only refuse writes that no legitimate Provider code path performs. This spec is the static half of the proof; the live half (the five recorded exclusions
 * stay writable under `kiorly.pay_ledger_guard=deny` through the Provider-mounted PspConfigService, PayControlPlaneService and PayUnifiedService) is in
 * ../test/pay-ledger-guard.int.spec.ts. Evidence labels: CODE-READ on the pinned sources below, off-line (no database, Nest, network or git).
 *
 * What it proves:
 *  1. The register (../test/pay-ledger-guard-register.json) is the 20-table universe: 15 guarded + 5 recorded exclusions, no overlap, RefundDestinationChoice is one of the 15.
 *  2. Legitimate writers exist for each of the 5 recorded exclusions in the pinned @kiorly/platform library (vendor/kiorly-platform = backend-components 5d2df9c4, 0.64.0):
 *     PayFraudAssessment, PayMatchSignal, PayOrgProviderPref <- pay-unified.service.ts; PayKillSwitch <- pay-control-plane.service.ts; PspSetting <- psp-config.service.ts.
 *     The Provider mounts this PayModule (apps/api/src/app.module.ts) and its boot path creates AppModule, so those writers are live Provider code paths.
 *  3. RefundDestinationChoice has 0 TypeScript writers in the Provider and in the pinned library: it is MARKETPLACE-owned and only the Marketplace owner writes it.
 *  4. The Provider process itself owns 0 writers to any of the 20 money tables; the only Provider-side writes are the 4 already-guarded tables in the non-runtime demo
 *     seed script (apps/api/prisma/demo/seed-deployed.ts), which is not the service runtime and stays refused on a deny database, as today.
 *  5. T-B2b ratchet: the reviewed writer map of the pinned library (13 files -> tables) is pinned here. A new writer file, a new table written by an existing file, a writer
 *     that disappears (an exclusion whose proof returns 0 writers), or a writer to RefundDestinationChoice / any other guarded table fails this test until re-reviewed.
 *     That is "a test fails if any other table gains a Provider writer".
 *  6. The two dormant SQL functions that touch RefundDestinationChoice (growth_erase_subject, growth_purge_expired_v2) still have 0 callers in the Provider process.
 */
interface Exclusion { table: string; owner: string; reason: string; writerFiles: string[]; expiry: string }
interface Register { version: number; guarded: string[]; exclusions: Exclusion[]; moneyTables: string[] }

const API = path.resolve(__dirname, '..'); // apps/api
const ROOT = path.resolve(API, '..', '..'); // repository root
const LIB_SRC = path.join(ROOT, 'vendor', 'kiorly-platform', 'src');
const REGISTER = JSON.parse(fs.readFileSync(path.join(API, 'test', 'pay-ledger-guard-register.json'), 'utf8')) as Register;

/** The 19 Pay-owner money tables (14 guarded + 5 exclusions) plus the MARKETPLACE-owned kernel variant RefundDestinationChoice = 20. Pinned from the Option B ruling. */
const EXPECTED_MONEY_TABLES = [
  'PaymentIntent', 'PaymentAttempt', 'PaymentDispute', 'PaymentMethodToken', 'Refund', 'Payout', 'LedgerTx', 'LedgerEntry', 'PayLink', 'PayLinkIssue', 'PayRoutingDecision', 'PayWebhookInbox',
  'PspSettlementFile', 'PspSettlementLine', 'RefundDestinationChoice',
  'PayFraudAssessment', 'PayKillSwitch', 'PayMatchSignal', 'PayOrgProviderPref', 'PspSetting',
];
const EXPECTED_EXCLUSIONS = ['PayFraudAssessment', 'PayKillSwitch', 'PayMatchSignal', 'PayOrgProviderPref', 'PspSetting'];
const EXPECTED_EXCLUSION_WRITERS: Record<string, string[]> = {
  PayFraudAssessment: ['pay/pay-unified.service.ts'],
  PayKillSwitch: ['pay/orchestration/pay-control-plane.service.ts'],
  PayMatchSignal: ['pay/pay-unified.service.ts'],
  PayOrgProviderPref: ['pay/pay-unified.service.ts'],
  PspSetting: ['pay/psp-config.service.ts'],
};
/**
 * Reviewed writer map of the pinned @kiorly/platform library to the 20 money tables: direct Prisma delegate write statements (<client>.<model>.<create|update|upsert|delete...>),
 * non-spec production source. `LedgerEntry` has no direct delegate writer; it is written only nested inside `ledgerTx.create` in pay/pay-ledger.ts.
 * All files except the five exclusion writers belong to the guarded hard-disable / owner-port surface: on a deny database the row guard refuses them (the 15 triggers).
 */
const EXPECTED_LIBRARY_WRITERS: Record<string, string[]> = {
  PaymentIntent: ['pay/orchestration/pay-orchestrator.service.ts', 'pay/orchestration/pay-started-sweeper.ts', 'pay/pay-payouts.service.ts', 'pay/pay-reads.handle.ts', 'pay/pay.service.ts'],
  PaymentAttempt: ['pay/orchestration/pay-orchestrator.service.ts', 'pay/orchestration/pay-started-sweeper.ts', 'pay/pay.service.ts'],
  PaymentDispute: ['pay/pay-payouts.service.ts', 'pay/pay.service.ts'],
  PaymentMethodToken: ['pay/orchestration/pay-orchestrator.service.ts'],
  Refund: ['pay/pay.service.ts'],
  Payout: ['pay/pay-payouts.service.ts', 'pay/pay.service.ts'],
  LedgerTx: ['pay/pay-ledger.ts', 'pay/recovery/recovery-ledger.prisma.ts'],
  LedgerEntry: [],
  PayLink: ['pay/pay.service.ts'],
  PayLinkIssue: ['pay/orchestration/pay-link-reconcile.ts', 'pay/orchestration/pay-orchestrator.service.ts', 'pay/pay-unified.service.ts'],
  PayRoutingDecision: ['pay/orchestration/pay-orchestrator.service.ts'],
  PayWebhookInbox: ['pay/pay-webhook-inbox.service.ts'],
  PspSettlementFile: ['pay/pay-reconcile.service.ts'],
  PspSettlementLine: ['pay/pay-reconcile.service.ts'],
  RefundDestinationChoice: [],
  PayFraudAssessment: ['pay/pay-unified.service.ts'],
  PayKillSwitch: ['pay/orchestration/pay-control-plane.service.ts'],
  PayMatchSignal: ['pay/pay-unified.service.ts'],
  PayOrgProviderPref: ['pay/pay-unified.service.ts'],
  PspSetting: ['pay/psp-config.service.ts'],
};
/** Provider-side (non-test, non-migration, non-generated) writes to the 20: only the demo seed script, and only 4 already-guarded tables. */
const EXPECTED_PROVIDER_WRITERS: Record<string, string[]> = {
  'apps/api/prisma/demo/seed-deployed.ts': ['LedgerTx', 'PaymentIntent', 'Payout', 'Refund'],
};

const WRITE_OPS = 'create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany';
const modelOf = (table: string): string => table[0]!.toLowerCase() + table.slice(1);
const WRITE_PATTERNS = EXPECTED_MONEY_TABLES.map((table) => ({ table, re: new RegExp('\\.' + modelOf(table) + '\\s*\\.\\s*(?:' + WRITE_OPS + ')\\s*\\(', 'g') }));
const RAW_SQL = new RegExp('(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+"?(' + EXPECTED_MONEY_TABLES.join('|') + ')"?\\b', 'gi');

/** The money tables a TypeScript source writes through a Prisma delegate (any client identifier: prisma, tx, this.prisma, ...). Sorted, unique. */
export function delegateWriteTables(source: string): string[] {
  return WRITE_PATTERNS.filter(({ re }) => { re.lastIndex = 0; return re.test(source); }).map(({ table }) => table);
}
/** The money tables a source writes in raw SQL (INSERT INTO / UPDATE / DELETE FROM). Sorted, unique. */
export function rawSqlWriteTables(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(RAW_SQL)) found.add(m[1]!);
  return [...found].sort();
}

const PROD_FILE = /\.(ts|mjs|cjs)$/;
const SKIP_FILE = /(\.(spec|test|int\.spec|unit\.spec|e2e\.spec|e2e-spec)\.ts|\.test\.m?js|\.d\.ts)$/;
function walk(dir: string, out: string[] = [], accept: (file: string) => boolean = (file) => PROD_FILE.test(file), skip: (file: string) => boolean = (file) => SKIP_FILE.test(file)): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (['generated', 'node_modules', 'dist', '.git', 'coverage', 'migrations', '.cache'].includes(e.name)) continue;
      walk(p, out, accept, skip);
    } else if (accept(e.name) && !skip(e.name)) out.push(p);
  }
  return out;
}
function writerMap(root: string, files: string[], withRawSql = false): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const f of files) {
    const source = fs.readFileSync(f, 'utf8');
    const tables = [...new Set([...delegateWriteTables(source), ...(withRawSql ? rawSqlWriteTables(source) : [])])].sort();
    if (tables.length) map[path.relative(root, f).split(path.sep).join('/')] = tables;
  }
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
}
/** Every table in the 20-key universe mapped to its sorted writer files under one library root. */
function libraryWriterMap(): Record<string, string[]> {
  const files = walk(LIB_SRC);
  const out: Record<string, string[]> = Object.fromEntries(EXPECTED_MONEY_TABLES.map((t) => [t, [] as string[]]));
  for (const f of files) {
    const rel = path.relative(LIB_SRC, f).split(path.sep).join('/');
    for (const table of delegateWriteTables(fs.readFileSync(f, 'utf8'))) out[table]!.push(rel);
  }
  for (const t of Object.keys(out)) out[t]!.sort();
  return out;
}
const read = (...parts: string[]): string => fs.readFileSync(path.join(...parts), 'utf8');
/** The balanced `[...]` array that follows a marker (handles nested arrays such as a conditional `...(... ? [X] : [])` inside imports). */
function arrayAfter(source: string, marker: string): string {
  const start = source.indexOf(marker);
  if (start < 0) return '';
  const open = source.indexOf('[', start);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '[') depth++;
    else if (source[i] === ']') { depth--; if (depth === 0) return source.slice(open, i + 1); }
  }
  return '';
}

describe('Pay ledger guard writer proof (AH-C2 Phase B step 5, Option B — required test of the guard PR)', () => {
  it('the register is the 20-table money universe: 15 guarded (including RefundDestinationChoice) + 5 recorded exclusions, disjoint', () => {
    expect(REGISTER.guarded).toHaveLength(15);
    expect(REGISTER.exclusions).toHaveLength(5);
    expect(REGISTER.exclusions.map((e) => e.table)).toEqual(EXPECTED_EXCLUSIONS);
    expect(REGISTER.guarded).toContain('RefundDestinationChoice');
    expect(REGISTER.moneyTables).toEqual(EXPECTED_MONEY_TABLES);
    expect([...REGISTER.guarded, ...EXPECTED_EXCLUSIONS].sort()).toEqual([...EXPECTED_MONEY_TABLES].sort());
    expect(new Set(REGISTER.moneyTables).size).toBe(20);
    for (const e of REGISTER.exclusions) {
      expect({ table: e.table, owner: e.owner.length > 20, reason: e.reason.length > 40, writerFiles: e.writerFiles.length > 0, expiry: e.expiry }).toEqual({ table: e.table, owner: true, reason: true, writerFiles: true, expiry: e.expiry });
      // expiry is measurable, not a calendar date
      expect(e.expiry).toMatch(/P12-16 PR-4 owner composition is live/);
      expect(e.expiry).toMatch(/returns 0 writer statements/);
      expect(e.expiry).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
    }
  });

  it('every recorded exclusion has legitimate writers in the pinned @kiorly/platform library (0.64.0, backend-components 5d2df9c4)', () => {
    const library = libraryWriterMap();
    for (const table of EXPECTED_EXCLUSIONS) {
      expect({ table, files: library[table] }).toEqual({ table, files: EXPECTED_EXCLUSION_WRITERS[table] });
      const row = REGISTER.exclusions.find((e) => e.table === table)!;
      expect({ table, registeredWriters: row.writerFiles }).toEqual({ table, registeredWriters: EXPECTED_EXCLUSION_WRITERS[table] });
      // the writer file really contains at least one delegate write statement for this table (not a comment or a read)
      const source = fs.readFileSync(path.join(LIB_SRC, EXPECTED_EXCLUSION_WRITERS[table]![0]!), 'utf8');
      expect({ table, statements: delegateWriteTables(source).includes(table) }).toEqual({ table, statements: true });
      const writes = [...source.matchAll(new RegExp('\\.' + modelOf(table) + '\\s*\\.\\s*(?:' + WRITE_OPS + ')\\s*\\(', 'g'))].length;
      expect({ table, atLeastOneStatement: writes >= 1 }).toEqual({ table, atLeastOneStatement: true });
    }
  });

  it('the Provider really mounts those writers: AppModule imports the pinned PayModule, the boot path boots AppModule, and PayModule registers the three writer services and their controllers', () => {
    const appModule = read(API, 'src', 'app.module.ts');
    expect(appModule).toMatch(/import\s*\{[^}]*\bPayModule\b[^}]*\}\s*from\s*'@kiorly\/platform\/pay\/pay-public'/);
    const importsBlock = arrayAfter(appModule, 'imports:');
    expect(importsBlock.length).toBeGreaterThan(100);
    expect(importsBlock).toMatch(/\bPayModule\b/);
    const boot = read(API, 'src', 'provider-bootstrap.ts');
    expect(boot).toMatch(/import\('\.\/app\.module'\)/);
    expect(boot).toMatch(/NestFactory\.create\(AppModule\b/);
    const payModule = read(LIB_SRC, 'pay', 'pay.module.ts');
    expect(payModule).toMatch(/@Global\(\)/);
    const providers = payModule.match(/providers:\s*\[([^\]]*)\]/)?.[1] ?? '';
    const controllers = payModule.match(/controllers:\s*\[([^\]]*)\]/)?.[1] ?? '';
    for (const name of ['PayControlPlaneService', 'PayUnifiedService', 'PspConfigService']) expect({ name, provider: providers.includes(name) }).toEqual({ name, provider: true });
    for (const name of ['PayControlPlaneController', 'PayOpsController', 'PayFinanceController']) expect({ name, controller: controllers.includes(name) }).toEqual({ name, controller: true });
  });

  it('RefundDestinationChoice (the 15th guarded table) has 0 TypeScript writers in the Provider and in the pinned library; it is MARKETPLACE-owned and only read by the library', () => {
    const library = libraryWriterMap();
    expect(library.RefundDestinationChoice).toEqual([]);
    expect(read(LIB_SRC, 'common', 'ports', 'owner-port-catalogue.ts')).toMatch(/RefundDestinationChoice:\s*'MARKETPLACE'/);
    const providerWriters = writerMap(ROOT, walk(path.join(API, 'src')), true);
    const rdWriters = Object.entries(providerWriters).filter(([, tables]) => tables.includes('RefundDestinationChoice'));
    expect(rdWriters).toEqual([]);
    // every library mention of the model is a read/type/ownership entry, never a delegate write or raw SQL write
    const mentions = walk(LIB_SRC).filter((f) => fs.readFileSync(f, 'utf8').includes('RefundDestinationChoice'));
    expect(mentions.length).toBeGreaterThan(0);
    for (const f of mentions) {
      const s = fs.readFileSync(f, 'utf8');
      expect({ file: path.relative(LIB_SRC, f), writes: delegateWriteTables(s).filter((t) => t === 'RefundDestinationChoice'), raw: rawSqlWriteTables(s).filter((t) => t === 'RefundDestinationChoice') })
        .toEqual({ file: path.relative(LIB_SRC, f), writes: [], raw: [] });
    }
  });

  it('the Provider service owns 0 writers to the 20 money tables; the only Provider-side writes are 4 already-guarded tables in the non-runtime demo seed script', () => {
    const runtimeFiles = walk(path.join(API, 'src'));
    expect(runtimeFiles.length).toBeGreaterThan(50); // the scan really walked the Provider source (guards against an empty directory passing silently)
    const runtimeWriters = writerMap(ROOT, runtimeFiles, true);
    expect(runtimeWriters).toEqual({});
    // prisma demo/seed scripts, provider scripts and repo scripts (non-test files; generated client and migrations excluded)
    const files = [...walk(path.join(API, 'prisma')), ...walk(path.join(API, 'scripts')), ...walk(path.join(ROOT, 'scripts'))];
    const writers = writerMap(ROOT, files, true);
    expect(writers).toEqual(EXPECTED_PROVIDER_WRITERS);
    // the demo seed is not the service runtime: its writes are only to guarded tables, never to a recorded exclusion or RefundDestinationChoice
    for (const table of Object.values(EXPECTED_PROVIDER_WRITERS)[0]!) {
      expect({ table, guarded: REGISTER.guarded.includes(table) }).toEqual({ table, guarded: true });
    }
  });

  it('T-B2b ratchet: the reviewed writer map of the pinned library is unchanged, so no other money table gained a provider writer and no exclusion lost its writers', () => {
    const library = libraryWriterMap();
    expect(library).toEqual(EXPECTED_LIBRARY_WRITERS);
    // the written set is exactly the 18 Pay-owner tables with a direct delegate writer (LedgerEntry is written only nested through LedgerTx); RefundDestinationChoice alone has none
    const written = Object.entries(library).filter(([, files]) => files.length > 0).map(([table]) => table).sort();
    expect(written).toEqual(EXPECTED_MONEY_TABLES.filter((t) => t !== 'RefundDestinationChoice' && t !== 'LedgerEntry').sort());
    // every recorded exclusion is still written (a grep returning 0 is the measured expiry trigger) ...
    for (const table of EXPECTED_EXCLUSIONS) expect({ table, writers: library[table]!.length >= 1 }).toEqual({ table, writers: true });
    // ... and none of the 15 guarded tables is among the exclusions' writer tables by accident
    for (const table of REGISTER.guarded) expect({ table, zeroWriter: library[table]!.length === 0 }).toEqual({ table, zeroWriter: table === 'RefundDestinationChoice' || table === 'LedgerEntry' });
  });

  it('the dormant SQL writers of RefundDestinationChoice (growth_erase_subject, growth_purge_expired_v2) keep 0 callers in the Provider process', () => {
    const supplement = read(API, 'prisma', 'migrations', '00000000000001_baseline_supplement', 'migration.sql');
    expect(supplement).toMatch(/FUNCTION public\.growth_erase_subject\(/);
    expect(supplement).toMatch(/UPDATE "RefundDestinationChoice" SET "sub" = v_hash WHERE "sub" = p_sub/);
    expect(supplement).toMatch(/FUNCTION public\.growth_purge_expired_v2\(/);
    expect(supplement).toMatch(/DELETE FROM "RefundDestinationChoice" WHERE "chosenAt"/);
    const files = [...walk(path.join(API, 'src')), ...walk(path.join(API, 'scripts')), ...walk(path.join(ROOT, 'scripts')), ...walk(path.join(API, 'prisma'))];
    const callers = files.filter((f) => /growth_erase_subject|growth_purge_expired_v2/.test(fs.readFileSync(f, 'utf8')));
    expect(callers.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  describe('the scanner itself (negative controls)', () => {
    it('sees delegate writes through any client identifier and ignores reads', () => {
      expect(delegateWriteTables("await this.prisma.payKillSwitch.create({ data: {} });")).toEqual(['PayKillSwitch']);
      expect(delegateWriteTables('await tx.pspSetting.upsert({ where: {}, create: {}, update: {} });')).toEqual(['PspSetting']);
      expect(delegateWriteTables('return prisma.payMatchSignal.findMany({ where: { status: "OPEN" } });')).toEqual([]);
      expect(delegateWriteTables('const x = prisma.refundDestinationChoice.findUnique({ where: { refundId } });')).toEqual([]);
      expect(delegateWriteTables('const r = await db.payFraudAssessment.updateMany({ where: { id } });')).toEqual(['PayFraudAssessment']);
    });
    it('sees raw SQL writes and ignores plain reads/comments', () => {
      expect(rawSqlWriteTables('await prisma.$executeRawUnsafe(`INSERT INTO "RefundDestinationChoice" ("id") VALUES ($1)`, id);')).toEqual(['RefundDestinationChoice']);
      expect(rawSqlWriteTables('DELETE FROM "PayKillSwitch" WHERE id = $1')).toEqual(['PayKillSwitch']);
      expect(rawSqlWriteTables('const rows = await prisma.$queryRawUnsafe(`select count(*) from "PaymentIntent"`);')).toEqual([]);
    });
  });
});
