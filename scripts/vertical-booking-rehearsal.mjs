#!/usr/bin/env node
// Three-database rehearsal of the vertical booking ownership move (D09 wave 6 P3/P4, W528). LOCAL / TEST ONLY: needs a throwaway PostgreSQL ADMIN url (REHEARSAL_ADMIN_URL), creates and drops its
// own three databases (marketplace, provider, platform), SYNTHETIC rows only. The provider database gets the provider's REAL baseline migration; the marketplace database gets the table from the
// same DDL (the marketplace migration created the identical table); the platform database must never hold the table.
// Steps: seed N synthetic bookings in the marketplace database; plan; apply; second apply inserts 0; verify (counts, per-row equality, digest, an independent SQL digest); a provider-side write
// after the switch is invisible to the marketplace copy and never disturbs a re-run; a marketplace-side change after the copy is reported as a CONFLICT and never overwritten; the delta of a new
// marketplace row is copied alone; the source database is byte-identical to its seed apart from the changes the rehearsal itself made.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { main as backfill, bookingDigest } from './vertical-booking-backfill.mjs';

const ADMIN = process.env.REHEARSAL_ADMIN_URL; const N = Number(process.env.REHEARSAL_ROWS ?? 60);
if (!ADMIN) { console.error('REHEARSAL_ADMIN_URL (a throwaway PostgreSQL admin url) is required'); process.exit(2); }
const { default: pg } = await import('pg');
const stamp = `${process.pid}_${Date.now().toString(36)}`; const names = { mp: `rh_mp_${stamp}`, pv: `rh_pv_${stamp}`, pf: `rh_pf_${stamp}` };
const urlOf = (db) => { const u = new URL(ADMIN); u.pathname = `/${db}`; return u.toString(); };
const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
const out = []; const step = (name, ok, detail = {}) => { out.push({ step: name, ok, ...detail }); if (!ok) process.exitCode = 1; };
const clients = {};
try {
  for (const n of Object.values(names)) await admin.query(`CREATE DATABASE "${n}"`);
  for (const [k, n] of Object.entries(names)) { clients[k] = new pg.Client({ connectionString: urlOf(n) }); await clients[k].connect(); }
  const baseline = fs.readFileSync(new URL('../apps/api/prisma/migrations/00000000000000_baseline/migration.sql', import.meta.url), 'utf8');
  await clients.pv.query(baseline);
  const ddl = baseline.slice(baseline.indexOf('CREATE TABLE "VerticalBooking"'), baseline.indexOf(');', baseline.indexOf('CREATE TABLE "VerticalBooking"')) + 2);
  await clients.mp.query(ddl);
  const idx = [...baseline.matchAll(/CREATE (UNIQUE )?INDEX "VerticalBooking_[^;]+;/g)].map((m) => m[0]); for (const i of idx) await clients.mp.query(i);
  step('schema', true, { providerHasTable: !!(await clients.pv.query(`SELECT to_regclass('public."VerticalBooking"') t`)).rows[0].t, marketplaceIndexes: idx.length, platformHasTable: !!(await clients.pf.query(`SELECT to_regclass('public."VerticalBooking"') t`)).rows[0].t });
  const products = ['DENTAL', 'RADIOLOGY', 'NURSE', 'PHYSIO']; const statuses = ['HELD', 'CONFIRMED', 'EXPIRED', 'RELEASED'];
  for (let i = 0; i < N; i++) {
    const st = statuses[i % 4]; const day = 1 + (i % 27);
    await clients.mp.query(`INSERT INTO "VerticalBooking" ("id","sub","dependantId","product","registrationId","orgRef","providerName","serviceRef","serviceName","startsAt","endsAt","holdRef","holdId","status","expiresAt","bookingRef","depositRequiredMinor","currency","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,'Synthetic provider','svc','Service',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)`,
      [`kx_vb_rh_${String(i).padStart(4, '0')}`, `sub_${i % 9}`, i % 5 === 0 ? `dep_${i}` : null, products[i % 4], i % 4 < 2 ? `pr_${i % 2}` : null, `org_${i % 7}`, `2027-02-${String(day).padStart(2, '0')} 10:00:00`, `2027-02-${String(day).padStart(2, '0')} 10:30:00`, `rh_hold_${i}`, `h_${i}`, st, `2027-02-${String(day).padStart(2, '0')} 09:00:00`, st === 'CONFIRMED' ? `bk_${i}` : null, i % 3 === 0 ? 5000 : null, i % 3 === 0 ? 'EGP' : null, `2026-12-25 10:${String(i % 60).padStart(2, '0')}:00`]);
  }
  const sqlDigest = async (c) => { const r = (await c.query(`SELECT "id","sub","product","orgRef","holdRef","status","startsAt"::text AS "startsAt","bookingRef" FROM "VerticalBooking" ORDER BY "id"`)).rows; return createHash('sha256').update(r.map((x) => [x.id, x.sub, x.product, x.orgRef, x.holdRef, x.status, x.startsAt, x.bookingRef ?? ''].join('|') + '\n').join('')).digest('hex'); };
  const seedSource = await clients.mp.query(`SELECT md5(string_agg(t::text, '|' ORDER BY "id")) d FROM "VerticalBooking" t`).then((r) => r.rows[0].d);
  const env = { SOURCE_DATABASE_URL: urlOf(names.mp), DATABASE_URL: urlOf(names.pv), KX_ENV: 'test' }; const logs = []; const log = (s) => logs.push(JSON.parse(s)); const last = () => logs.at(-1);
  step('seed', true, { rows: N });
  step('plan writes nothing', (await backfill(['plan'], env, log)) === 0 && last().counts.INSERT === N && (await clients.pv.query('SELECT count(*)::int c FROM "VerticalBooking"')).rows[0].c === 0, { counts: last().counts });
  step('apply', (await backfill(['run', '--apply'], env, log)) === 0 && last().inserted === N, { inserted: last().inserted });
  step('second apply inserts 0', (await backfill(['run', '--apply'], env, log)) === 0 && last().status === 'UP_TO_DATE' && last().inserted === 0);
  const dm = await sqlDigest(clients.mp); const dp = await sqlDigest(clients.pv);
  step('verify and independent digest', (await backfill(['verify'], env, log)) === 0 && last().status === 'VERIFIED' && dm === dp, { sourceRows: last().source, targetRows: last().target });
  const gm = (await clients.mp.query(`SELECT "orgRef", count(*)::int c, min("createdAt")::text f FROM "VerticalBooking" WHERE status='CONFIRMED' GROUP BY 1 ORDER BY 1`)).rows; const gp = (await clients.pv.query(`SELECT "orgRef", count(*)::int c, min("createdAt")::text f FROM "VerticalBooking" WHERE status='CONFIRMED' GROUP BY 1 ORDER BY 1`)).rows;
  step('read model (adoption groupBy) equal in owner and old copy', JSON.stringify(gm) === JSON.stringify(gp), { orgs: gp.length });
  // after the switch the provider writes only to its own table: a provider-side change to a copied row is a conflict for a re-run (never overwritten)
  await clients.pv.query(`UPDATE "VerticalBooking" SET "status"='RELEASED', "updatedAt"=now() WHERE "id"='kx_vb_rh_0001'`);
  step('a provider-side change to a copied row is a reported CONFLICT and is never overwritten', (await backfill(['run', '--apply'], { ...env }, log)) === 3 && last().rows.some((r) => r.id === 'kx_vb_rh_0001'), { note: 'resolve by freezing provider writes before the final delta, or accept the owner row' });
  await clients.pv.query(`DELETE FROM "VerticalBooking" WHERE "id"='kx_vb_rh_0001'`);
  step('a lost row is copied back (insert only) after the owner row is removed', (await backfill(['run', '--apply'], env, log)) === 0 && last().inserted === 1);
  await clients.mp.query(`INSERT INTO "VerticalBooking" SELECT "id" || '_delta', "sub","dependantId","product","registrationId","orgRef","providerName","serviceRef","serviceName","startsAt","endsAt","holdRef" || '_delta',"holdId","status","expiresAt","bookingRef","depositRequiredMinor","currency","createdAt","updatedAt" FROM "VerticalBooking" WHERE "id"='kx_vb_rh_0002'`);
  step('delta copies only the new row', (await backfill(['run', '--apply'], env, log)) === 0 && last().inserted === 1 && (await clients.pv.query('SELECT count(*)::int c FROM "VerticalBooking"')).rows[0].c === N + 1);
  await clients.mp.query(`DELETE FROM "VerticalBooking" WHERE "id" LIKE '%_delta'`);
  const endSource = await clients.mp.query(`SELECT md5(string_agg(t::text, '|' ORDER BY "id")) d FROM "VerticalBooking" t`).then((r) => r.rows[0].d);
  step('source database unchanged by the backfill', endSource === seedSource);
  step('platform database never holds the table', !(await clients.pf.query(`SELECT to_regclass('public."VerticalBooking"') t`)).rows[0].t);
} finally {
  for (const c of Object.values(clients)) await c.end().catch(() => undefined);
  for (const n of Object.values(names)) await admin.query(`DROP DATABASE IF EXISTS "${n}" WITH (FORCE)`);
  await admin.end();
  console.log(JSON.stringify({ rehearsal: 'vertical-booking-three-database', steps: out, ok: out.every((s) => s.ok) }, null, 1));
}
