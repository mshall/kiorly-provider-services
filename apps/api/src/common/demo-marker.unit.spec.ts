import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO_TARGETS, markDemoRows, planDemoRemoval, removeDemoRows, removalSql, removalWhere, type SqlClient } from '@kiorly/platform/common/demo-data';
import { parseMode } from '../../scripts/demo-data-remove';

const API_ROOT = join(__dirname, '../..');
const schema = readFileSync(join(API_ROOT, 'prisma/schema.prisma'), 'utf8');
const migration = readFileSync(join(API_ROOT, 'prisma/migrations/00000000000003_demo_marker/migration.sql'), 'utf8');

function fake() {
  const sql: string[] = [];
  const db: SqlClient = {
    async $executeRawUnsafe(s: string) { sql.push(s); return 0; },
    async $queryRawUnsafe(s: string) { sql.push(s); return [{ n: 0 }] as never; },
  };
  return { db, sql };
}

describe('provider DemoMarker schema and migration', () => {
  it('declares the durable marker side table with the composite key and lookup index the platform SQL uses', () => {
    const block = /model DemoMarker \{[\s\S]*?\n\}/.exec(schema)?.[0] ?? '';
    expect(block).not.toBe('');
    expect(block).toMatch(/tableName\s+String/);
    expect(block).toMatch(/rowId\s+String/);
    expect(block).toMatch(/dataClass\s+String\s+@default\("DEMO"\)/);
    expect(block).toMatch(/batch\s+String\s+@default\("seed-demo"\)/);
    expect(block).toMatch(/createdAt\s+DateTime\s+@default\(now\(\)\)/);
    expect(block).toContain('@@id([tableName, rowId])');
    expect(block).toContain('@@index([dataClass, tableName])');
  });

  it('ships the additive migration that creates the side table and its index', () => {
    expect(migration).toContain('CREATE TABLE "DemoMarker"');
    expect(migration).toContain('"tableName" TEXT NOT NULL');
    expect(migration).toContain('"rowId" TEXT NOT NULL');
    expect(migration).toContain('"dataClass" TEXT NOT NULL DEFAULT \'DEMO\'');
    expect(migration).toContain('"batch" TEXT NOT NULL DEFAULT \'seed-demo\'');
    expect(migration).toContain('"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP');
    expect(migration).toContain('CONSTRAINT "DemoMarker_pkey" PRIMARY KEY ("tableName","rowId")');
    expect(migration).toContain('CREATE INDEX "DemoMarker_dataClass_tableName_idx" ON "DemoMarker"("dataClass", "tableName")');
    expect(migration).not.toMatch(/\b(DROP|ALTER|TRUNCATE)\b/i);
  });
});

describe('demo-data marker and removal SQL (pinned @kiorly/platform)', () => {
  it('removal selects ONLY through the DemoMarker table, never by id pattern, date or tenant', async () => {
    const { db, sql } = fake();
    await removeDemoRows(db); await planDemoRemoval(db);
    const deletes = sql.filter((s) => /^DELETE FROM/.test(s) && !/"DemoMarker"/.test(s.split(' WHERE ')[0]));
    expect(deletes.length).toBeGreaterThan(20);
    for (const s of deletes) {
      expect(s).toContain('"DemoMarker"');
      expect(s).not.toMatch(/LIKE|starts_with|ILIKE|createdAt|tenantId|clinicId|~/);
    }
    for (const s of sql.filter((x) => /^SELECT COUNT/.test(x) && x.includes('FROM "') && !x.startsWith('SELECT COUNT(*)::int AS n FROM "DemoMarker"'))) {
      expect(s).toContain('"DemoMarker"');
      expect(s).not.toMatch(/LIKE|starts_with/);
    }
  });

  it('every removal statement is restricted to dataClass DEMO and a single table name', () => {
    for (const t of DEMO_TARGETS) {
      const w = removalWhere(t);
      expect(w).toContain(`"dataClass" = 'DEMO'`);
      expect(w).toMatch(/"tableName" = '[A-Za-z]+'/);
      expect(removalSql(t).del.startsWith(`DELETE FROM "${t.table}" WHERE `)).toBe(true);
    }
  });

  it('children are removed before their parents and every parent exists', () => {
    const order = DEMO_TARGETS.map((t) => t.table);
    for (const t of DEMO_TARGETS) if (t.childOf) {
      expect(order).toContain(t.childOf.parent);
      expect(order.indexOf(t.table)).toBeLessThan(order.indexOf(t.childOf.parent));
    }
  });

  it('tagging uses ON CONFLICT DO NOTHING (idempotent) and binds the batch', async () => {
    const { db, sql } = fake();
    await markDemoRows(db, { batch: 'x' });
    expect(sql.length).toBeGreaterThan(20);
    for (const s of sql) { expect(s).toContain('ON CONFLICT DO NOTHING'); expect(s).toContain('$1'); }
  });

  it('markers are deleted only for known tables, last', async () => {
    const { db, sql } = fake();
    await removeDemoRows(db);
    expect(sql[sql.length - 1]).toMatch(/^DELETE FROM "DemoMarker" WHERE "dataClass" = 'DEMO' AND "tableName" IN \(/);
  });
});

describe('demo-data:remove CLI flags', () => {
  it('dry run is the default', () => expect(parseMode([])).toBe('dry-run'));
  it('--confirm is required to delete', () => { expect(parseMode(['--confirm'])).toBe('confirm'); expect(parseMode(['--dry-run'])).toBe('dry-run'); });
  it('--mark is a standalone one-time backfill mode', () => expect(parseMode(['--mark'])).toBe('mark'));
  it('refuses contradictory or unknown flags', () => {
    expect(() => parseMode(['--dry-run', '--confirm'])).toThrow();
    expect(() => parseMode(['--force'])).toThrow();
    expect(() => parseMode(['--mark', '--confirm'])).toThrow();
    expect(() => parseMode(['--mark', '--dry-run'])).toThrow();
  });
});
