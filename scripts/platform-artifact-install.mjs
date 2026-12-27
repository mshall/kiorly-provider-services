// Installs @kiorly/platform from its pinned release asset (AH-D3 / ADR-214 P3, gate G02) instead of building it. Building it runs the package's dev setup, which fetches
// another product repository's schema; the asset is built once in mshall/kiorly-backend-components (workflow release-platform-artifact) and pinned here by SHA-256.
// Used by scripts/bootstrap.mjs only when libs.lock.json has `artifacts.platform`. Fail closed: a bad pin, a host outside the allowlist, a body over the cap, a digest
// mismatch or a `source` that differs from the pinned `platform.ref` stops bootstrap and nothing is installed. No retry, no fallback to a source build (remove the pin to roll back).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HEX64 = /^[0-9a-f]{64}$/; const HEX40 = /^[0-9a-f]{40}$/;
const URL_RE = /^https:\/\/github\.com\/mshall\/kiorly-backend-components\/releases\/download\/(platform-v([^/]+))\/(kiorly-platform-[^/]+\.tgz)$/;
export const HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
export const MAX_BYTES = 64 * 1024 * 1024;

/** Pure pin check: returns problems (empty = ok). `platformRef` is the pinned `platform.ref` the asset must have been built from. */
export function checkPin(pin, platformRef) {
  const p = [];
  if (!pin || typeof pin !== 'object') return ['artifacts.platform is missing'];
  const m = URL_RE.exec(pin.url ?? '');
  if (!m) p.push(`url is not a platform release asset of mshall/kiorly-backend-components: ${pin.url}`);
  else {
    if (m[2] !== pin.version) p.push(`tag version ${m[2]} differs from pin version ${pin.version}`);
    if (m[3] !== `kiorly-platform-${pin.version}.tgz`) p.push(`asset name ${m[3]} does not match version ${pin.version}`);
  }
  if (!HEX64.test(pin.sha256 ?? '')) p.push('sha256 must be 64 lowercase hex');
  if (!HEX40.test(pin.source ?? '')) p.push('source must be a 40-char commit');
  else if (pin.source !== platformRef) p.push(`source ${pin.source} differs from platform.ref ${platformRef}: the asset must be built from the pinned platform commit`);
  return p;
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export async function download(url, fetchImpl) {
  const res = await fetchImpl(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const host = new URL(res.url || url).host;
  if (!HOSTS.has(host)) throw new Error(`download ended on a host outside the allowlist: ${host}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error(`download is ${buf.length} bytes, over the ${MAX_BYTES} cap`);
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) throw new Error('download is not gzip data');
  return buf;
}

/** Installs the pinned asset into <root>/vendor/kiorly-platform and records the stamps `libs.mjs` reads, so it skips the source build. Returns 'installed' or 'up-to-date'. */
export async function installPlatformArtifact({ root, pin, platformRef, fetchImpl = fetch, log = console.log }) {
  const problems = checkPin(pin, platformRef);
  if (problems.length) throw new Error(`artifacts.platform rejected:\n  ${problems.join('\n  ')}`);
  const vendor = path.join(root, 'vendor'); const dest = path.join(vendor, 'kiorly-platform'); const stampFile = path.join(vendor, '.built.json');
  const stamps = fs.existsSync(stampFile) ? JSON.parse(fs.readFileSync(stampFile, 'utf8')) : {};
  if (fs.existsSync(path.join(dest, 'package.json')) && stamps.platform === platformRef && stamps.platformArtifact === pin.sha256) { log(`platform artifact ${pin.version} up to date`); return 'up-to-date'; }
  const buf = await download(pin.url, fetchImpl);
  const got = sha256(buf);
  if (got !== pin.sha256) throw new Error(`digest mismatch for ${path.basename(pin.url)}: pinned ${pin.sha256}, downloaded ${got}`);
  fs.mkdirSync(vendor, { recursive: true });
  const tgz = path.join(vendor, `.${path.basename(pin.url)}.part`); fs.writeFileSync(tgz, buf);
  const staging = path.join(vendor, '.kiorly-platform.staging'); fs.rmSync(staging, { recursive: true, force: true }); fs.mkdirSync(staging, { recursive: true });
  try {
    execFileSync('tar', ['-xzf', tgz, '-C', staging, '--strip-components=1']);
    const pkg = JSON.parse(fs.readFileSync(path.join(staging, 'package.json'), 'utf8'));
    if (pkg.name !== '@kiorly/platform' || pkg.version !== pin.version) throw new Error(`asset holds ${pkg.name}@${pkg.version}, pin says @kiorly/platform@${pin.version}`);
    fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(staging, dest);
  } finally { fs.rmSync(tgz, { force: true }); fs.rmSync(staging, { recursive: true, force: true }); }
  stamps.platform = platformRef; stamps.platformArtifact = pin.sha256;
  fs.writeFileSync(stampFile, JSON.stringify(stamps, null, 1) + '\n');
  log(`platform artifact ${pin.version} installed (sha256 ${pin.sha256.slice(0, 12)}...)`);
  return 'installed';
}
