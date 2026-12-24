#!/usr/bin/env node
// Partner registry backfill (V20.2 F-01 / D10, W260): copies PartnerRegistration rows from the database that used to own them (the Marketplace's) into the PROVIDER database,
// which is the owner from now on. One-shot, IDEMPOTENT, additive (INSERT only), DRY-RUN by default, TEST only. Never prints a secret, a ciphertext or a connection string.
//   node scripts/partner-registry-backfill.mjs plan     [--check-decrypt]   classify every source row against the target, write nothing
//   node scripts/partner-registry-backfill.mjs run      --apply             insert the MISSING rows (one transaction); an existing row is never updated
//   node scripts/partner-registry-backfill.mjs verify                       every source row exists identically in the target (ids, kind, key, active, ciphertext digests)
// Environment: SOURCE_DATABASE_URL (read only), DATABASE_URL (the provider database), KX_ENV=test for --apply (anything else refuses), FIELD_ENCRYPTION_KEY (only with --check-decrypt).
// Row outcomes: INSERT (missing in target), SAME (identical), CONFLICT (same id, different content: reported with the differing COLUMN NAMES, never overwritten),
// KEY_CONFLICT (the client key is already used by another id: a unique key, never overwritten). Any conflict exits 3 and --apply writes nothing.
// While both services still share ONE database the source and the target are the same database: the registry is already where the provider reads it (status SHARED_DATABASE, nothing to copy).
// Exit codes: 0 ok (PLANNED, APPLIED, UP_TO_DATE, VERIFIED, SHARED_DATABASE), 2 usage / missing input, 3 conflicts, 4 refused (not TEST, undecryptable ciphertext, target table missing), 5 verification failed.
import { createDecipheriv, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const COLUMNS = ['id', 'kind', 'name', 'baseUrl', 'clientKey', 'clientSecretEnc', 'webhookSecretEnc', 'active', 'labRegistrationId', 'createdAt', 'updatedAt'];
/** Timestamps are read as the server's text (`::text`), so equal rows compare equal byte for byte; a Date (a caller's own rows) is normalised to ISO. */
const norm = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const digest = (v) => createHash('sha256').update(String(v ?? '')).digest('hex').slice(0, 12);

/** Columns whose value differs between two rows (names only: the values may be secrets). `updatedAt` is compared like any other column. */
export function differingColumns(a, b) { return COLUMNS.filter((c) => norm(a[c]) !== norm(b[c])); }

/**
 * Classify the source rows against the target rows. Pure (unit tested).
 * @returns {{ rows: { id: string, outcome: 'INSERT'|'SAME'|'CONFLICT'|'KEY_CONFLICT', columns?: string[] }[], counts: Record<string, number> }}
 */
export function classifyRows(source, target) {
  const byId = new Map(target.map((r) => [r.id, r]));
  const byKey = new Map(target.map((r) => [r.clientKey, r]));
  const rows = [...source].sort((x, y) => (x.id < y.id ? -1 : 1)).map((s) => {
    const t = byId.get(s.id);
    if (t) { const columns = differingColumns(s, t); return columns.length ? { id: s.id, outcome: 'CONFLICT', columns } : { id: s.id, outcome: 'SAME' }; }
    const k = byKey.get(s.clientKey);
    if (k) return { id: s.id, outcome: 'KEY_CONFLICT', columns: ['clientKey'] };
    return { id: s.id, outcome: 'INSERT' };
  });
  const counts = { INSERT: 0, SAME: 0, CONFLICT: 0, KEY_CONFLICT: 0 };
  for (const r of rows) counts[r.outcome]++;
  return { rows, counts };
}

/** Digest of the registry as the verify step compares it: ids, kind, key, active and a digest of each ciphertext (never the ciphertext). */
export function registryDigest(rows) {
  const h = createHash('sha256');
  for (const r of [...rows].sort((x, y) => (x.id < y.id ? -1 : 1))) h.update([r.id, r.kind, r.clientKey, r.active, digest(r.clientSecretEnc), digest(r.webhookSecretEnc)].join('|')).update('\n');
  return h.digest('hex');
}

/** True when a `v1.<iv>.<tag>.<ct>` field ciphertext decrypts under the base64 32-byte key (the same format `encryptField` writes). Empty ciphertext is not a ciphertext. */
export function decryptsUnder(enc, keyB64) {
  try {
    const [v, iv, tag, ct] = String(enc).split('.');
    if (v !== 'v1') return false;
    const d = createDecipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
    return true;
  } catch { return false; }
}

const q = (id) => `"${id.replace(/"/g, '""')}"`;
const COLS_SQL = COLUMNS.map(q).join(', ');
const sameDatabase = (a, b) => { const u = (s) => { const x = new URL(s); return `${x.hostname}:${x.port || 5432}${x.pathname}`; }; return u(a) === u(b); };
const dbName = (s) => new URL(s).pathname.slice(1);

async function readRegistry(client) {
  const t = await client.query(`SELECT to_regclass('public."PartnerRegistration"') AS t`);
  if (!t.rows[0].t) return null;
  // timestamps come back as the server sent them (no Date round trip) so a copy is byte-exact
  return (await client.query(`SELECT ${COLUMNS.map((c) => (c === 'createdAt' || c === 'updatedAt' ? `${q(c)}::text AS ${q(c)}` : q(c))).join(', ')} FROM "PartnerRegistration" ORDER BY "id"`)).rows;
}

export async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const cmd = argv[0]; const flag = (n) => argv.includes(`--${n}`);
  if (!['plan', 'run', 'verify'].includes(cmd)) { log('usage: partner-registry-backfill.mjs plan|run|verify [--apply] [--check-decrypt]'); return 2; }
  const src = env.SOURCE_DATABASE_URL; const dst = env.DATABASE_URL;
  if (!src || !dst) { log('SOURCE_DATABASE_URL and DATABASE_URL are required'); return 2; }
  if (sameDatabase(src, dst)) { log(JSON.stringify({ status: 'SHARED_DATABASE', note: 'source and target are the same database: the registry is already where the provider reads it, nothing to copy', database: dbName(dst) })); return 0; }
  if (flag('apply') && env.KX_ENV !== 'test') { log('refused: --apply needs KX_ENV=test (live data moves only through the owner gate)'); return 4; }
  const { default: pg } = await import('pg');
  const a = new pg.Client({ connectionString: src }); const b = new pg.Client({ connectionString: dst });
  await a.connect(); await b.connect();
  try {
    const source = await readRegistry(a);
    if (!source) { log('refused: the source has no PartnerRegistration table'); return 4; }
    const target = await readRegistry(b);
    if (!target) { log('refused: the target has no PartnerRegistration table (run the provider migrations first)'); return 4; }
    if (flag('check-decrypt') || cmd === 'run') {
      if (!env.FIELD_ENCRYPTION_KEY) { if (flag('check-decrypt')) { log('--check-decrypt needs FIELD_ENCRYPTION_KEY'); return 2; } }
      else {
        const bad = source.filter((r) => !(decryptsUnder(r.clientSecretEnc, env.FIELD_ENCRYPTION_KEY) && (r.kind === 'LAB_NURSE' ? true : decryptsUnder(r.webhookSecretEnc, env.FIELD_ENCRYPTION_KEY)))).map((r) => r.id);
        if (bad.length) { log(JSON.stringify({ status: 'UNDECRYPTABLE', ids: bad, note: 'the field-encryption key of this service does not open these rows: copy would store credentials the provider cannot use; re-encrypt with the secrets owner first' })); return 4; }
      }
    }
    if (cmd === 'verify') {
      const t = new Map(target.map((r) => [r.id, r]));
      const missing = source.filter((r) => !t.has(r.id)).map((r) => r.id);
      const differ = source.filter((r) => t.has(r.id) && differingColumns(r, t.get(r.id)).length).map((r) => r.id);
      const ok = !missing.length && !differ.length && registryDigest(source) === registryDigest(source.map((r) => t.get(r.id)).filter(Boolean));
      log(JSON.stringify({ status: ok ? 'VERIFIED' : 'MISMATCH', source: source.length, target: target.length, missing, differ, digest: registryDigest(source) }));
      return ok ? 0 : 5;
    }
    const plan = classifyRows(source, target);
    const conflicts = plan.counts.CONFLICT + plan.counts.KEY_CONFLICT;
    if (cmd === 'plan' || !flag('apply')) { log(JSON.stringify({ status: conflicts ? 'CONFLICTS' : 'PLANNED', dryRun: true, counts: plan.counts, rows: plan.rows.filter((r) => r.outcome !== 'SAME') })); return conflicts ? 3 : 0; }
    if (conflicts) { log(JSON.stringify({ status: 'CONFLICTS', applied: 0, counts: plan.counts, rows: plan.rows.filter((r) => r.outcome.endsWith('CONFLICT')) })); return 3; }
    const todo = new Set(plan.rows.filter((r) => r.outcome === 'INSERT').map((r) => r.id));
    let inserted = 0;
    await b.query('BEGIN');
    try {
      for (const r of source.filter((x) => todo.has(x.id))) {
        const res = await b.query(`INSERT INTO "PartnerRegistration" (${COLS_SQL}) VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT ("id") DO NOTHING`, COLUMNS.map((c) => r[c]));
        inserted += res.rowCount ?? 0;
      }
      await b.query('COMMIT');
    } catch (e) { await b.query('ROLLBACK'); throw e; }
    log(JSON.stringify({ status: todo.size ? 'APPLIED' : 'UP_TO_DATE', inserted, counts: plan.counts }));
    return 0;
  } finally { await a.end(); await b.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '<url>')); process.exit(1); });
