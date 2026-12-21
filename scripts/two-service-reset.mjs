#!/usr/bin/env node
/**
 * Two-service CI: reset the PROVIDER database between tests.
 * Truncates every table of the public schema except _prisma_migrations (RESTART IDENTITY CASCADE), then re-seeds the only row the provider needs to exist
 * after a truncate: ControlState id 1 (the control-plane version counter). Flag definitions are NOT re-seeded here: the evaluator fails closed from the code
 * catalogue for a key without a row, and FlagValue rows only ever hold OFF overrides, so an empty table means "defaults".
 * Usage: DATABASE_URL=postgresql://... node scripts/two-service-reset.mjs   (refuses any database whose name does not contain "test" or "two_service")
 * Evidence: UNVERIFIED in a real two-service job until the marketplace job runs it.
 */
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) { console.error('two-service-reset: DATABASE_URL is required'); process.exit(2); }
const dbName = new URL(url).pathname.replace(/^\//, '');
if (!/test|two_service/i.test(dbName)) { console.error(`two-service-reset: refusing to truncate "${dbName}" (name must contain "test" or "two_service")`); process.exit(2); }

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'");
  if (rows.length) await client.query(`TRUNCATE ${rows.map((r) => `"public"."${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  await client.query('INSERT INTO "ControlState" ("id", "version") VALUES (1, 1) ON CONFLICT ("id") DO NOTHING');
  console.log(`two-service-reset: truncated ${rows.length} tables in ${dbName}, ControlState seeded`);
} finally { await client.end(); }
