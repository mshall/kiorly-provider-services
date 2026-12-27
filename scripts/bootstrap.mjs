#!/usr/bin/env node
// Kiorly provider-services setup entry. Shared build tooling lives ONCE, in the @kiorly/platform repository (mshall/kiorly-backend-components); this script only fetches that
// repository at the commit pinned in libs.lock.json ("platform") and runs its tools/libs.mjs against this repository. Nothing of that tool is copied here.
//   node scripts/bootstrap.mjs                 pinned libraries + the platform package into vendor/ (gitignored)
//   node scripts/bootstrap.mjs --prisma-client the provider's own Prisma client from apps/api/prisma/schema.prisma (after `npm install`)
//   node scripts/bootstrap.mjs --check         fail when vendor/ does not match libs.lock.json
// `npm run setup` runs all three steps in order.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPlatformArtifact } from './platform-artifact-install.mjs';
import { installSchemaSource } from './schema-source-install.mjs';

const REPO = 'kiorly-provider-services'; // this repository's identity (every message below names it)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { platform, artifacts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'libs.lock.json'), 'utf8'));
if (!platform?.repo || !/^[0-9a-f]{40}$/.test(platform.ref ?? '')) { console.error(`${REPO}: bootstrap: libs.lock.json needs "platform": { "repo", "ref" (a full commit sha) }`); process.exit(2); }
const src = path.join(ROOT, 'vendor/.platform-src');
const git = (...a) => execFileSync('git', ['-C', src, ...a], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim();
const head = () => { try { return git('rev-parse', 'HEAD'); } catch { return ''; } };
if (head() !== platform.ref) {
  fs.rmSync(src, { recursive: true, force: true }); fs.mkdirSync(src, { recursive: true });
  git('init', '-q'); git('fetch', '-q', '--depth', '1', platform.repo, platform.ref); git('checkout', '-q', '--detach', 'FETCH_HEAD');
  if (head() !== platform.ref) { console.error(`${REPO}: bootstrap fetched ${head()} but libs.lock.json pins ${platform.ref}`); process.exit(1); }
}
// AH-D3 / ADR-214 P3 (G02): when libs.lock.json pins `artifacts.platform` (release asset, SHA-256), the package is installed from that verified tarball and libs.mjs skips its
// source build (which fetches another product repository's schema). Only the default run installs; --check and --prisma-client never download. Remove the pin to roll back.
if (artifacts?.platform && !process.argv.slice(2).some((a) => a === '--check' || a === '--prisma-client')) await installPlatformArtifact({ root: ROOT, pin: artifacts.platform, platformRef: platform.ref });
// G02 / AH-C2: the schema inputs of scripts/derive-schema.mjs come from the pinned `artifacts.schemaSource` release asset (verified by SHA-256) instead of the Marketplace repository.
if (artifacts?.schemaSource && !process.argv.slice(2).some((a) => a === '--check' || a === '--prisma-client')) await installSchemaSource({ root: ROOT, pin: artifacts.schemaSource });
execFileSync('node', [path.join(src, 'tools/libs.mjs'), '--root', ROOT, ...process.argv.slice(2)], { stdio: 'inherit', cwd: ROOT });
