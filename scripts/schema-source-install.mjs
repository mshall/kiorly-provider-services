// Installs and reads the pinned SCHEMA-SOURCE release asset (gate G02, AH-C2 schema derivation). `scripts/derive-schema.mjs` derives this repository's own database schema from two
// Marketplace-owned files (schema.prisma and the table-database-map). They used to be fetched from the Marketplace repository at build and CI time; the producer
// (mshall/kiorly-backend-components, workflow release-schema-source) now publishes them ONCE, verbatim, as an immutable content-addressed release asset, and this repository pins it
// by SHA-256 in libs.lock.json `artifacts.schemaSource`. Fail closed: a bad pin, a foreign host, a body over the cap, a digest mismatch, an unexpected entry, a recorded file digest
// that does not match its file or a recorded commit that differs from the pin stops the install; nothing is installed and there is no fallback. Remove the pin to roll back.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { download, sha256 } from './platform-artifact-install.mjs';

const HEX64 = /^[0-9a-f]{64}$/; const HEX40 = /^[0-9a-f]{40}$/;
const URL_RE = /^https:\/\/github\.com\/mshall\/kiorly-backend-components\/releases\/download\/schema-source-([0-9a-f]{12})\/kiorly-schema-source-([0-9a-f]{12})\.tgz$/;
export const ENTRIES = ['schema.prisma', 'table-database-map.json', 'SOURCE.json'];

/** Pure pin check: returns problems (empty = ok). `schemaCommit` is the Marketplace commit the producer copied the files from. */
export function checkPin(pin) {
  const p = [];
  if (!pin || typeof pin !== 'object') return ['artifacts.schemaSource is missing'];
  const m = URL_RE.exec(pin.url ?? '');
  if (!m) p.push(`url is not a schema-source release asset of mshall/kiorly-backend-components: ${pin.url}`);
  else if (m[1] !== m[2]) p.push('tag and asset name name different schema commits');
  if (!HEX64.test(pin.sha256 ?? '')) p.push('sha256 must be 64 lowercase hex');
  if (!HEX40.test(pin.schemaCommit ?? '')) p.push('schemaCommit must be a 40-char commit');
  else if (m && !pin.schemaCommit.startsWith(m[1])) p.push(`schemaCommit ${pin.schemaCommit.slice(0, 12)} does not match the asset key ${m[1]}`);
  return p;
}

const hash = (buf) => createHash('sha256').update(buf).digest('hex');
const dirOf = (root) => path.join(root, 'vendor', 'schema-source');

/** Reads the installed files and re-verifies them against SOURCE.json and the pin. Returns { schema, map, commit }. Throws on any mismatch (used by derive-schema, so a tampered vendor/ fails). */
export function readSchemaSource(root, pin) {
  const problems = checkPin(pin); if (problems.length) throw new Error(`artifacts.schemaSource rejected:\n  ${problems.join('\n  ')}`);
  const d = dirOf(root);
  if (!ENTRIES.every((f) => fs.existsSync(path.join(d, f)))) throw new Error('schema source is not installed: run `node scripts/bootstrap.mjs`');
  const schema = fs.readFileSync(path.join(d, 'schema.prisma')); const map = fs.readFileSync(path.join(d, 'table-database-map.json'));
  const rec = JSON.parse(fs.readFileSync(path.join(d, 'SOURCE.json'), 'utf8'));
  if (rec.schema !== 1) throw new Error('SOURCE.json: schema version 1 expected');
  if (rec.marketplace?.sha !== pin.schemaCommit) throw new Error(`SOURCE.json records schema commit ${rec.marketplace?.sha}, the pin says ${pin.schemaCommit}`);
  if (rec.files?.['schema.prisma'] !== hash(schema)) throw new Error('schema.prisma does not match its recorded digest');
  if (rec.files?.['table-database-map.json'] !== hash(map)) throw new Error('table-database-map.json does not match its recorded digest');
  return { schema: schema.toString('utf8'), map: map.toString('utf8'), commit: rec.marketplace.sha };
}

/** Installs the pinned asset into <root>/vendor/schema-source. Returns 'installed' or 'up-to-date'. */
export async function installSchemaSource({ root, pin, fetchImpl = fetch, log = console.log }) {
  const problems = checkPin(pin);
  if (problems.length) throw new Error(`artifacts.schemaSource rejected:\n  ${problems.join('\n  ')}`);
  const vendor = path.join(root, 'vendor'); const dest = dirOf(root); const stampFile = path.join(vendor, '.built.json');
  const stamps = fs.existsSync(stampFile) ? JSON.parse(fs.readFileSync(stampFile, 'utf8')) : {};
  if (stamps.schemaSource === pin.sha256) { try { readSchemaSource(root, pin); log(`schema source ${pin.schemaCommit.slice(0, 12)} up to date`); return 'up-to-date'; } catch { /* reinstall */ } }
  const buf = await download(pin.url, fetchImpl);
  const got = sha256(buf);
  if (got !== pin.sha256) throw new Error(`digest mismatch for ${path.basename(pin.url)}: pinned ${pin.sha256}, downloaded ${got}`);
  fs.mkdirSync(vendor, { recursive: true });
  const tgz = path.join(vendor, `.${path.basename(pin.url)}.part`); fs.writeFileSync(tgz, buf);
  const staging = path.join(vendor, '.schema-source.staging'); fs.rmSync(staging, { recursive: true, force: true }); fs.mkdirSync(staging, { recursive: true });
  try {
    const names = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).split('\n').filter(Boolean).filter((f) => !f.endsWith('/')).sort();
    const want = ENTRIES.map((f) => `schema-source/${f}`).sort();
    if (names.join('\n') !== want.join('\n')) throw new Error(`asset entries must be exactly ${want.join(', ')}; found ${names.join(', ')}`);
    execFileSync('tar', ['-xzf', tgz, '-C', staging, '--strip-components=1']);
    fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(staging, dest);
  } finally { fs.rmSync(tgz, { force: true }); fs.rmSync(staging, { recursive: true, force: true }); }
  try { readSchemaSource(root, pin); } catch (e) { fs.rmSync(dest, { recursive: true, force: true }); throw e; }
  stamps.schemaSource = pin.sha256; fs.writeFileSync(stampFile, JSON.stringify(stamps, null, 1) + '\n');
  log(`schema source ${pin.schemaCommit.slice(0, 12)} installed (sha256 ${pin.sha256.slice(0, 12)}...)`);
  return 'installed';
}
