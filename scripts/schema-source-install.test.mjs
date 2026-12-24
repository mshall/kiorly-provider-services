// Offline tests for scripts/schema-source-install.mjs (G02 / AH-C2): pin rules, fail closed on digest/host/entries/recorded digests/commit, install + stamp, idempotence, tamper detection,
// and the end-to-end rule that derive-schema --check works with every marketplace URL rewritten to an invalid host (when this checkout pins the asset).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { checkPin, installSchemaSource, readSchemaSource } from './schema-source-install.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHA = 'c'.repeat(40); const KEY = SHA.slice(0, 12);
const SCHEMA = 'model Thing {\n  id String @id\n}\n'; const MAP = JSON.stringify({ models: { Thing: { db: 'PROVIDER' } } });
const h = (s) => createHash('sha256').update(s).digest('hex');
function tarball({ schema = SCHEMA, map = MAP, commit = SHA, extra, recSchema } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ssi-')); const s = path.join(d, 'schema-source'); fs.mkdirSync(s);
  fs.writeFileSync(path.join(s, 'schema.prisma'), schema); fs.writeFileSync(path.join(s, 'table-database-map.json'), map);
  fs.writeFileSync(path.join(s, 'SOURCE.json'), JSON.stringify({ schema: 1, marketplace: { repo: 'r', sha: commit }, files: { 'schema.prisma': h(recSchema ?? schema), 'table-database-map.json': h(map) } }));
  if (extra) fs.writeFileSync(path.join(s, extra), 'x');
  execFileSync('tar', ['-czf', path.join(d, 'a.tgz'), '-C', d, 'schema-source']); return fs.readFileSync(path.join(d, 'a.tgz'));
}
const pinFor = (buf, over = {}) => ({ url: `https://github.com/mshall/kiorly-backend-components/releases/download/schema-source-${KEY}/kiorly-schema-source-${KEY}.tgz`, sha256: h(buf), schemaCommit: SHA, ...over });
const fakeFetch = (buf, url = 'https://objects.githubusercontent.com/x', ok = true) => async () => ({ ok, status: ok ? 200 : 404, url, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) });
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ssi-root-'));
const run = (b, over, r = root(), f) => installSchemaSource({ root: r, pin: pinFor(b, over), fetchImpl: f ?? fakeFetch(b), log() {} });

test('checkPin accepts a good pin and names every defect', () => {
  const b = tarball(); assert.deepEqual(checkPin(pinFor(b)), []);
  assert.ok(checkPin(pinFor(b, { url: 'https://example.com/kiorly-schema-source-' + KEY + '.tgz' })).length);
  assert.ok(checkPin(pinFor(b, { url: pinFor(b).url.replace('/download/', '/latest/download/') })).length);
  assert.ok(checkPin(pinFor(b, { sha256: 'abc' })).some((p) => p.includes('sha256')));
  assert.ok(checkPin(pinFor(b, { schemaCommit: 'd'.repeat(40) })).some((p) => p.includes('asset key')));
  assert.ok(checkPin(pinFor(b, { schemaCommit: 'short' })).some((p) => p.includes('40-char')));
  assert.ok(checkPin(undefined).length);
});
test('installs verbatim, stamps, and is idempotent; a tampered install is repaired, not trusted', async () => {
  const b = tarball(); const r = root();
  assert.equal(await run(b, {}, r), 'installed');
  const got = readSchemaSource(r, pinFor(b)); assert.equal(got.schema, SCHEMA); assert.equal(got.map, MAP); assert.equal(got.commit, SHA);
  assert.equal(await run(b, {}, r, async () => { throw new Error('no network expected'); }), 'up-to-date');
  fs.appendFileSync(path.join(r, 'vendor/schema-source/schema.prisma'), '// edited\n');
  assert.throws(() => readSchemaSource(r, pinFor(b)), /recorded digest/);
  assert.equal(await run(b, {}, r), 'installed'); assert.equal(readSchemaSource(r, pinFor(b)).schema, SCHEMA);
});
test('a digest mismatch installs nothing', async () => {
  const b = tarball(); const r = root();
  await assert.rejects(run(b, { sha256: '0'.repeat(64) }, r), /digest mismatch/);
  assert.equal(fs.existsSync(path.join(r, 'vendor/schema-source')), false); assert.equal(fs.existsSync(path.join(r, 'vendor/.built.json')), false);
});
test('refuses a foreign host, a non-gzip body, an HTTP error, an extra entry, a wrong recorded digest and a wrong recorded commit', async () => {
  const b = tarball();
  await assert.rejects(run(b, {}, root(), fakeFetch(b, 'https://evil.example/x')), /allowlist/);
  const junk = Buffer.from('not gzip at all, plain text body'); await assert.rejects(run(junk, {}, root()), /gzip/);
  await assert.rejects(run(b, {}, root(), fakeFetch(b, undefined, false)), /HTTP 404/);
  const extra = tarball({ extra: 'notes.txt' }); await assert.rejects(run(extra), /entries must be exactly/);
  const lie = tarball({ recSchema: 'something else' }); const r = root(); await assert.rejects(run(lie, {}, r), /recorded digest/); assert.equal(fs.existsSync(path.join(r, 'vendor/schema-source')), false);
  const other = tarball({ commit: 'd'.repeat(40) }); await assert.rejects(run(other), /records schema commit/);
});
test('readSchemaSource fails closed when nothing is installed', () => assert.throws(() => readSchemaSource(root(), pinFor(tarball())), /not installed/));

// End to end on THIS checkout: with the asset pinned, derive-schema --check must succeed while every marketplace URL is rewritten to an invalid host.
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'libs.lock.json'), 'utf8'));
test('derive-schema --check passes with the marketplace blocked when artifacts.schemaSource is pinned', { skip: !lock.artifacts?.schemaSource || !fs.existsSync(path.join(ROOT, 'vendor/schema-source')) }, () => {
  const cfg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ssi-git-')), 'gitconfig');
  fs.writeFileSync(cfg, '[url "https://blocked.invalid/marketplace/"]\n\tinsteadOf = https://github.com/mshall/kiorly-marketplace\n\tinsteadOf = git@github.com:mshall/kiorly-marketplace\n');
  const r = spawnSync(process.execPath, ['scripts/derive-schema.mjs', '--check'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /--check: OK \d+ models .*\(pinned schema-source asset\)/); assert.doesNotMatch(r.stderr + r.stdout, /blocked\.invalid|kiorly-marketplace\.git/);
});

// The image's dependency layer runs `node scripts/bootstrap.mjs` after copying only a few files: every sibling module bootstrap imports (and what those import) must be copied there (W313 found this once).
test('the Dockerfile dependency layer copies every script bootstrap.mjs needs', () => {
  const docker = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8'); const seen = new Set(); const q = ['scripts/bootstrap.mjs'];
  while (q.length) { const f = q.pop(); if (seen.has(f)) continue; seen.add(f); for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/from '(\.\/[^']+\.mjs)'/g)) q.push(path.posix.join('scripts', m[1].slice(2))); }
  for (const f of seen) assert.match(docker, new RegExp(`^COPY ${f.replace(/[.]/g, '\\.')} ${f.replace(/[.]/g, '\\.')}$`, 'm'), `${f} is not copied into the dependency layer`);
});
