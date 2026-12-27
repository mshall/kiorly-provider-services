// Offline tests for scripts/platform-artifact-install.mjs (AH-D3 P3): pin rules, fail closed on digest/host/gzip/name, install + stamps, idempotence.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkPin, installPlatformArtifact, sha256 } from './platform-artifact-install.mjs';

const REF = 'a'.repeat(40);
function tarball(version = '1.2.3', name = '@kiorly/platform') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pai-')); fs.mkdirSync(path.join(d, 'package/dist'), { recursive: true });
  fs.writeFileSync(path.join(d, 'package/package.json'), JSON.stringify({ name, version })); fs.writeFileSync(path.join(d, 'package/dist/x.js'), '// ok\n');
  execFileSync('tar', ['-czf', path.join(d, 'a.tgz'), '-C', d, 'package']); return fs.readFileSync(path.join(d, 'a.tgz'));
}
const pinFor = (buf, over = {}) => ({ version: '1.2.3', url: 'https://github.com/mshall/kiorly-backend-components/releases/download/platform-v1.2.3/kiorly-platform-1.2.3.tgz', sha256: sha256(buf), source: REF, ...over });
const fakeFetch = (buf, url = 'https://objects.githubusercontent.com/x', ok = true) => async () => ({ ok, status: ok ? 200 : 404, url, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) });
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pai-root-'));

test('checkPin accepts a good pin and names every defect', () => {
  const b = tarball(); assert.deepEqual(checkPin(pinFor(b), REF), []);
  assert.ok(checkPin(pinFor(b, { url: 'https://github.com/mshall/kiorly-backend-components/releases/latest/download/kiorly-platform-1.2.3.tgz' }), REF).length);
  assert.ok(checkPin(pinFor(b, { url: 'https://example.com/kiorly-platform-1.2.3.tgz' }), REF).length);
  assert.ok(checkPin(pinFor(b, { sha256: 'abc' }), REF).some((p) => p.includes('sha256')));
  assert.ok(checkPin(pinFor(b, { source: 'b'.repeat(40) }), REF).some((p) => p.includes('platform.ref')));
  assert.ok(checkPin(pinFor(b, { version: '1.2.4' }), REF).length);
  assert.ok(checkPin(undefined, REF).length);
});
test('installs, stamps, and is idempotent', async () => {
  const b = tarball(); const r = root();
  assert.equal(await installPlatformArtifact({ root: r, pin: pinFor(b), platformRef: REF, fetchImpl: fakeFetch(b), log() {} }), 'installed');
  assert.equal(JSON.parse(fs.readFileSync(path.join(r, 'vendor/kiorly-platform/package.json'), 'utf8')).version, '1.2.3');
  const st = JSON.parse(fs.readFileSync(path.join(r, 'vendor/.built.json'), 'utf8')); assert.equal(st.platform, REF); assert.equal(st.platformArtifact, sha256(b));
  assert.equal(await installPlatformArtifact({ root: r, pin: pinFor(b), platformRef: REF, fetchImpl: async () => { throw new Error('no network expected'); }, log() {} }), 'up-to-date');
});
test('a digest mismatch installs nothing', async () => {
  const b = tarball(); const r = root();
  await assert.rejects(installPlatformArtifact({ root: r, pin: pinFor(b, { sha256: '0'.repeat(64) }), platformRef: REF, fetchImpl: fakeFetch(b), log() {} }), /digest mismatch/);
  assert.equal(fs.existsSync(path.join(r, 'vendor/kiorly-platform')), false); assert.equal(fs.existsSync(path.join(r, 'vendor/.built.json')), false);
});
test('refuses a foreign final host, a non-gzip body, an HTTP error and a package of another name', async () => {
  const b = tarball();
  await assert.rejects(installPlatformArtifact({ root: root(), pin: pinFor(b), platformRef: REF, fetchImpl: fakeFetch(b, 'https://evil.example/x'), log() {} }), /allowlist/);
  const junk = Buffer.from('not gzip at all, plain text body'); await assert.rejects(installPlatformArtifact({ root: root(), pin: pinFor(junk), platformRef: REF, fetchImpl: fakeFetch(junk), log() {} }), /gzip/);
  await assert.rejects(installPlatformArtifact({ root: root(), pin: pinFor(b), platformRef: REF, fetchImpl: fakeFetch(b, undefined, false), log() {} }), /HTTP 404/);
  const other = tarball('1.2.3', '@kiorly/other'); const r = root();
  await assert.rejects(installPlatformArtifact({ root: r, pin: pinFor(other), platformRef: REF, fetchImpl: fakeFetch(other), log() {} }), /holds @kiorly\/other/);
  assert.equal(fs.existsSync(path.join(r, 'vendor/kiorly-platform')), false);
});
