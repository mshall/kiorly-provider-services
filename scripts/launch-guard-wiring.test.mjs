// node --test scripts/launch-guard-wiring.test.mjs   (offline, no AWS)
// G19: every credentialed job of the deploy-capable workflows runs the launch guard first. The guard bundle is NOT copied here
// (a copy would be a byte-identical duplicate of the marketplace file and trip the no-copies ratchet); it is fetched at a pinned Clinic main SHA.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const WF = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), '.github', 'workflows');
const FILES = ['deploy-kx-test.yml', 'deploy-kx-test-sites.yml'];

const jobsOf = (text) => {
  const lines = text.split('\n'); const start = lines.findIndex((l) => l === 'jobs:');
  assert.ok(start >= 0);
  const jobs = []; let cur = null;
  for (const l of lines.slice(start + 1)) {
    const m = /^  ([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) { cur = { name: m[1], body: [] }; jobs.push(cur); } else if (cur) cur.body.push(l);
  }
  return jobs.map((j) => ({ name: j.name, body: j.body.join('\n') }));
};

for (const f of FILES) {
  test(`${f}: guard runs before credentials, TEST target, pinned bundle`, () => {
    const text = readFileSync(join(WF, f), 'utf8');
    let n = 0;
    for (const j of jobsOf(text)) {
      const cred = j.body.indexOf('aws-actions/configure-aws-credentials');
      if (cred < 0) continue;
      n += 1;
      const g = j.body.indexOf('launch-guard.mjs');
      assert.ok(g >= 0 && g < cred, `${f}/${j.name}: guard must precede credentials`);
      assert.match(j.body, /--target kx-test:provider-services --repo kiorly-provider-services/);
      assert.match(j.body, /--resources "\$GUARD_RESOURCES"/);
      assert.match(j.body, /LAUNCH_BLOCK_PIN: [0-9a-f]{40}\b/, 'bundle pin must be a full commit SHA');
      assert.match(j.body, /set -euo pipefail/, 'a failed fetch must stop the job (fail closed)');
    }
    assert.ok(n >= 1, 'no credentialed job found (test is stale)');
  });
}

test('both workflows pin the same Clinic SHA', () => {
  const pins = FILES.map((f) => /LAUNCH_BLOCK_PIN: ([0-9a-f]{40})/.exec(readFileSync(join(WF, f), 'utf8'))?.[1]);
  assert.ok(pins[0] && pins[0] === pins[1], `pins differ: ${pins}`);
});

// R-G1 (W189): `image_tag` re-releases an existing pinned tag without a rebuild; the guard stays first and every default is unchanged.
import { spawnSync } from 'node:child_process';
const RESOLVE = join(resolve(dirname(fileURLToPath(import.meta.url))), 'resolve-provider-tag.sh');
const resolveTag = (...args) => spawnSync('bash', [RESOLVE, ...args], { encoding: 'utf8' });

test('resolve-provider-tag: default is the main HEAD build tag, unchanged', () => {
  const r = resolveTag('', 'false', 'abcdef12');
  assert.equal(r.status, 0); assert.equal(r.stdout.trim(), 'abcdef12-provider-svc');
  assert.equal(resolveTag('', 'true', 'abcdef12').stdout.trim(), 'abcdef12-provider-svc');
});
test('resolve-provider-tag: an older pinned tag is accepted only with release=true', () => {
  const ok = resolveTag('0123abcd-provider-svc', 'true', 'abcdef12');
  assert.equal(ok.status, 0); assert.equal(ok.stdout.trim(), '0123abcd-provider-svc');
  assert.notEqual(resolveTag('0123abcd-provider-svc', 'false', 'abcdef12').status, 0, 'a re-release without release=true would silently do nothing');
});
test('resolve-provider-tag: floating or malformed tags are refused', () => {
  for (const t of ['latest', 'main', '0123abcd', '0123ABCD-provider-svc', '0123abcd-provider-svc-x', 'x/0123abcd-provider-svc', '0123abc-provider-svc', '$(id)-provider-svc', '0123abcd-provider-svc\nlatest']) {
    assert.notEqual(resolveTag(t, 'true', 'abcdef12').status, 0, `must refuse ${JSON.stringify(t)}`);
  }
});
test('deploy-kx-test.yml: image_tag input defaults to empty, skips the build, keeps the guard before credentials and the main-only gate', () => {
  const text = readFileSync(join(WF, 'deploy-kx-test.yml'), 'utf8');
  assert.match(text, /image_tag:\n(?:\s+.*\n)*?\s+type: string\n\s+default: ""/);
  const build = jobsOf(text).find((j) => j.name === 'build-push').body;
  assert.match(build, /^    if: github\.ref == 'refs\/heads\/main'$/m, 'main-only gate unchanged');
  assert.match(build, /resolve-provider-tag\.sh/);
  for (const step of ['amazon-ecr-login', 'docker/setup-buildx-action', 'docker/build-push-action']) {
    const block = build.split('\n      - ').find((b) => b.includes(step)); assert.ok(block, step);
    assert.match(block, /if: inputs\.image_tag == ''/, `${step} must be skipped when re-releasing`);
  }
  assert.ok(build.indexOf('launch-guard.mjs') < build.indexOf('describe-images'), 'guard before the registry check');
  assert.match(build, /if: inputs\.image_tag != ''/);
  assert.match(text, /tags: platform-provider=\$\{\{ needs\.build-push\.outputs\.tag \}\}/, 'release still pins the resolved tag');
});

// W189 R3: the optional Provider migration step runs behind the same guard, is off by default, cannot be combined with a re-release, and gates the release.
test('deploy-kx-test.yml: provider_migrate is off by default; the migrate job is guarded, TEST-host only and gates the release', () => {
  const text = readFileSync(join(WF, 'deploy-kx-test.yml'), 'utf8');
  assert.match(text, /provider_migrate:\n(?:\s+.*\n)*?\s+options: \["off", dry-run, apply\]\n\s+default: "off"/);
  const jobs = jobsOf(text);
  const m = jobs.find((j) => j.name === 'migrate'); assert.ok(m, 'migrate job');
  assert.match(m.body, /if: inputs\.provider_migrate != 'off' && inputs\.image_tag == ''/);
  assert.ok(m.body.indexOf('launch-guard.mjs') > 0 && m.body.indexOf('launch-guard.mjs') < m.body.indexOf('configure-aws-credentials'), 'guard before credentials');
  assert.match(m.body, /target: migrate/);
  assert.match(m.body, /run-provider-migrate-on-host\.sh/);
  const rel = jobs.find((j) => j.name === 'release').body;
  assert.match(rel, /needs: \[build-push, migrate\]/);
  assert.match(rel, /needs\.migrate\.result == 'success' \|\| needs\.migrate\.result == 'skipped'/, 'a failed migration stops the release; off (skipped) does not');
});
test('resolve-provider-tag: provider_migrate with image_tag is refused; Dockerfile keeps run as the LAST (default) stage and has a migrate target', () => {
  assert.notEqual(resolveTag('0123abcd-provider-svc', 'true', 'abcdef12', 'apply').status, 0);
  assert.equal(resolveTag('0123abcd-provider-svc', 'true', 'abcdef12', 'off').status, 0);
  assert.equal(resolveTag('', 'true', 'abcdef12', 'apply').status, 0);
  const d = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'Dockerfile'), 'utf8');
  const stages = [...d.matchAll(/^FROM .* AS (\w+)$/gm)].map((x) => x[1]);
  assert.ok(stages.includes('migrate')); assert.equal(stages.at(-1), 'run');
});
test('run-provider-migrate-on-host.sh refuses a non-TEST image, a bad mode and runs nothing else', () => {
  const sh = join(resolve(dirname(fileURLToPath(import.meta.url))), 'run-provider-migrate-on-host.sh');
  const r = (...a) => spawnSync('bash', [sh, ...a], { encoding: 'utf8', env: { PATH: process.env.PATH } }).status;
  assert.equal(r('apply', '1.dkr.ecr.eu-central-1.amazonaws.com/kx-prod/platform:abcdef12-provider-migrate'), 64);
  assert.equal(r('apply', '1.dkr.ecr.eu-central-1.amazonaws.com/kx-test/platform:latest'), 64);
  assert.equal(r('destroy', '1.dkr.ecr.eu-central-1.amazonaws.com/kx-test/platform:abcdef12-provider-migrate'), 64);
});
