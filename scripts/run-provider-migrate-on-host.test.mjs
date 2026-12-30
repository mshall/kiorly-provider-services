// node --test scripts/run-provider-migrate-on-host.test.mjs
// Q-475 red-first, offline script-level test of the migrate wrapper. No AWS, no Docker daemon, no database and no real credential:
// fake `aws`, `docker` and `flock` executables on PATH capture the SSM payload, run it locally against a stub env dir, and emulate only
// the container env-file merge (later file wins) plus the PROVIDER_MIGRATE status line the real script prints from the database name.
// Every stub password and URL below is synthetic; the assertions require that none of them ever appears in the wrapper output, the
// container argv or the SSM command payload.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const WRAPPER = join(dirname(fileURLToPath(import.meta.url)), 'run-provider-migrate-on-host.sh');
const IMAGE = '0123456789.dkr.ecr.eu-central-1.amazonaws.com/kx-test/platform:abcdef12-provider-migrate';

const PW = { platform: 'STUB_PLATFORM_PW_475', runtime: 'STUB_RUNTIME_PW_475', migrator: 'STUB_MIGRATOR_PW_475' };
const URLS = {
  platform: `postgresql://platform_runtime:${PW.platform}@postgres:5432/platform?schema=public`,
  runtime: `postgresql://kiorly_provider_runtime:${PW.runtime}@postgres:5432/kiorly_provider?schema=public`,
  migrator: `postgresql://kiorly_provider_migrator:${PW.migrator}@postgres:5432/kiorly_provider?schema=public`,
};
const ENV_PLATFORM = `DATABASE_URL=${URLS.platform}\n`;
const ENV_PROVIDER_DB = `DATABASE_URL=${URLS.runtime}\nKIORLY_FLAGS_PRODUCT=kiorly\n`;
const ENV_MIGRATOR = `DATABASE_URL=${URLS.migrator}\n`;

const FAKE_AWS = [
  '#!/usr/bin/env bash',
  'set -u',
  'cmd="$1 $2"',
  'case "$cmd" in',
  '  "ec2 describe-instances") echo "i-0123456789abcdef0"; exit 0 ;;',
  '  "ecr get-login-password") echo "stub-ecr-token"; exit 0 ;;',
  '  "ssm wait") exit 0 ;;',
  '  "ssm send-command")',
  '    shift 2; params=""',
  '    while [ $# -gt 0 ]; do',
  '      if [ "$1" = "--parameters" ]; then params="$2"; shift 2; else shift; fi',
  '    done',
  '    printf "%s" "$params" > "$STUB_STATE/params.json"',
  '    c="$(printf "%s" "$params" | jq -r ".commands[0]")"',
  '    bash -c "$c" > "$STUB_STATE/stdout" 2> "$STUB_STATE/stderr"',
  '    rc=$?',
  '    printf "%s" "$rc" > "$STUB_STATE/rc"',
  '    if [ "$rc" -eq 0 ]; then echo Success > "$STUB_STATE/status"; else echo Failed > "$STUB_STATE/status"; fi',
  '    echo "stub-command-id"',
  '    exit 0 ;;',
  '  "ssm get-command-invocation")',
  '    shift 2; q=""',
  '    while [ $# -gt 0 ]; do',
  '      if [ "$1" = "--query" ]; then q="$2"; shift 2; else shift; fi',
  '    done',
  '    case "$q" in',
  '      Status) cat "$STUB_STATE/status" ;;',
  '      StandardOutputContent) cat "$STUB_STATE/stdout" ;;',
  '      *) exit 1 ;;',
  '    esac',
  '    exit 0 ;;',
  '  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;',
  'esac',
  '',
].join('\n');

const FAKE_DOCKER = [
  '#!/usr/bin/env bash',
  'set -u',
  'case "$1" in',
  // docker login --password-stdin reads the password to EOF; drain stdin so the piped `aws ecr get-login-password` cannot die with SIGPIPE under the wrapper's `set -o pipefail`.
  '  login) cat >/dev/null; exit 0 ;;',
  '  pull) exit 0 ;;',
  '  network) echo "kx-test_default"; exit 0 ;;',
  '  run)',
  '    shift; files=()',
  '    while [ $# -gt 0 ]; do',
  '      case "$1" in',
  '        --rm) shift ;;',
  '        --network) shift 2 ;;',
  '        --env-file) files+=("$2"); shift 2 ;;',
  '        -e) shift 2 ;;',
  '        *) break ;;',
  '      esac',
  '    done',
  '    printf "%s\\n" "$@" > "$STUB_STATE/argv"',
  '    : > "$STUB_STATE/envfiles"',
  '    dburl=""',
  '    for f in "${files[@]}"; do',
  '      printf "%s\\n" "${f##*/}" >> "$STUB_STATE/envfiles"',
  '      v="$(sed -n "s/^DATABASE_URL=//p" "$f" | tail -n 1)"',
  '      [ -n "$v" ] && dburl="$v"',
  '    done',
  '    rest="${dburl#*://}"; userinfo="${rest%%@*}"; user="${userinfo%%:*}"; hostpart="${rest#*@}"; dbpart="${hostpart#*/}"; db="${dbpart%%\\?*}"',
  '    printf "%s\\n" "$user" > "$STUB_STATE/role"',
  '    mode="dry-run"; for a in "$@"; do [ "$a" = "--apply" ] && mode="apply"; done',
  '    printf "PROVIDER_MIGRATE status=PLANNED database=%s local=12 applied=0 pending=1 mode=%s (stub: no database contacted)\\n" "$db" "$mode"',
  '    exit 0 ;;',
  '  *) echo "fake docker: unsupported: $*" >&2; exit 1 ;;',
  'esac',
  '',
].join('\n');

const FAKE_FLOCK = ['#!/usr/bin/env bash', 'exit 0', ''].join('\n');

function setup(envFiles) {
  const tmp = mkdtempSync(join(tmpdir(), 'pmsh475-'));
  const bin = join(tmp, 'bin');
  const envDir = join(tmp, 'env');
  const state = join(tmp, 'state');
  mkdirSync(bin); mkdirSync(envDir); mkdirSync(state);
  for (const [name, body] of [['aws', FAKE_AWS], ['docker', FAKE_DOCKER], ['flock', FAKE_FLOCK]]) writeFileSync(join(bin, name), body, { mode: 0o755 });
  for (const [name, body] of Object.entries(envFiles)) writeFileSync(join(envDir, name), body);
  const read = (name) => { try { return readFileSync(join(state, name), 'utf8'); } catch { return null; } };
  const run = (mode = 'dry-run', extraEnv = {}) => {
    const r = spawnSync('bash', [WRAPPER, mode, IMAGE], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME ?? tmp, AWS_REGION: 'eu-central-1',
        STUB_STATE: state, KX_PROVIDER_MIGRATE_ENV_DIR: envDir, KX_PROVIDER_MIGRATE_LOCK_FILE: join(tmp, 'deploy.lock'),
        ...extraEnv,
      },
    });
    let out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    if (r.status !== 0) {
      // The wrapper only prints "provider migrate step failed (SSM status Failed)" when the payload dies; append what the stub recorded so a failure shows its real cause.
      const stubStderr = read('stderr');
      if (stubStderr !== null) out += `\n[stub stderr]\n${stubStderr}`;
      const stubRc = read('rc');
      if (stubRc !== null) out += `\n[stub rc] ${stubRc.trim()}`;
      const stubStdout = read('stdout');
      if (stubStdout) out += `\n[stub stdout]\n${stubStdout}`;
    }
    return { status: r.status, out };
  };
  return { tmp, state, envDir, run, read, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

function assertNoSecrets(text, where) {
  const t = String(text ?? '');
  for (const secret of [...Object.values(PW), 'postgresql://', 'postgres://']) {
    assert.ok(!t.includes(secret), `${where} leaked ${secret.startsWith('postgres') ? 'a database URL scheme' : 'a stub password'}`);
  }
}

test('own database present: env files are passed platform.env, provider-database.env, then the migrator env file; dry-run prints kiorly_provider only', () => {
  const s = setup({ 'platform.env': ENV_PLATFORM, 'provider-database.env': ENV_PROVIDER_DB, 'provider-migrator.env': ENV_MIGRATOR });
  try {
    const r = s.run('dry-run');
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /PROVIDER_MIGRATE status=PLANNED database=kiorly_provider\b/);
    assert.match(r.out, /mode=dry-run/);
    assert.equal(s.read('envfiles'), 'platform.env\nprovider-database.env\nprovider-migrator.env\n');
    assert.equal(s.read('role'), 'kiorly_provider_migrator\n');
    assert.equal(s.read('argv'), `${IMAGE}\nnode\nscripts/provider-migrate.mjs\n`);
    for (const [where, text] of [['stdout/stderr', r.out], ['container argv', s.read('argv')], ['SSM parameters', s.read('params.json')], ['host stderr', s.read('stderr')]]) assertNoSecrets(text, where);
  } finally { s.cleanup(); }
});

test('provider-database.env absent: today\'s behaviour is kept (platform.env only, database=platform), even when a placeholder migrator file exists', () => {
  const s = setup({ 'platform.env': ENV_PLATFORM, 'provider-migrator.env': ENV_MIGRATOR });
  try {
    const r = s.run('dry-run');
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /PROVIDER_MIGRATE status=PLANNED database=platform\b/);
    assert.equal(s.read('envfiles'), 'platform.env\n');
    assert.equal(s.read('role'), 'platform_runtime\n');
    for (const [where, text] of [['stdout/stderr', r.out], ['container argv', s.read('argv')], ['SSM parameters', s.read('params.json')]]) assertNoSecrets(text, where);
  } finally { s.cleanup(); }
});

test('apply forwards --apply and still runs as the migrator login on kiorly_provider', () => {
  const s = setup({ 'platform.env': ENV_PLATFORM, 'provider-database.env': ENV_PROVIDER_DB, 'provider-migrator.env': ENV_MIGRATOR });
  try {
    const r = s.run('apply');
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /PROVIDER_MIGRATE status=PLANNED database=kiorly_provider\b/);
    assert.match(r.out, /mode=apply/);
    assert.equal(s.read('envfiles'), 'platform.env\nprovider-database.env\nprovider-migrator.env\n');
    assert.equal(s.read('argv'), `${IMAGE}\nnode\nscripts/provider-migrate.mjs\n--apply\n`);
    assertNoSecrets(r.out, 'stdout/stderr');
  } finally { s.cleanup(); }
});

test('refuses before docker run when provider-database.env is present but the migrator credential env file is absent', () => {
  const s = setup({ 'platform.env': ENV_PLATFORM, 'provider-database.env': ENV_PROVIDER_DB });
  try {
    const r = s.run('dry-run');
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /PROVIDER_MIGRATE status=REFUSED reason=.*migrator/);
    assert.equal(s.read('envfiles'), null, 'docker run must not be reached');
    for (const [where, text] of [['stdout/stderr', r.out], ['container argv', s.read('argv')], ['SSM parameters', s.read('params.json')], ['host stderr', s.read('stderr')]]) assertNoSecrets(text, where);
  } finally { s.cleanup(); }
});

test('refuses when the migrator env file repeats the runtime DATABASE_URL', () => {
  const s = setup({ 'platform.env': ENV_PLATFORM, 'provider-database.env': ENV_PROVIDER_DB, 'provider-migrator.env': `DATABASE_URL=${URLS.runtime}\n` });
  try {
    const r = s.run('dry-run');
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /PROVIDER_MIGRATE status=REFUSED reason=.*repeats the runtime DATABASE_URL/);
    assert.equal(s.read('envfiles'), null, 'docker run must not be reached');
    assertNoSecrets(r.out, 'stdout/stderr'); assertNoSecrets(s.read('stderr') ?? '', 'host stderr');
  } finally { s.cleanup(); }
});

test('refuses when the migrator env file names the runtime role with any password, or has no DATABASE_URL', () => {
  for (const body of [`DATABASE_URL=postgresql://kiorly_provider_runtime:STUB_OTHER_PW_475@postgres:5432/kiorly_provider\n`, 'KIORLY_FLAGS_PRODUCT=kiorly\n']) {
    const s = setup({ 'platform.env': ENV_PLATFORM, 'provider-database.env': ENV_PROVIDER_DB, 'provider-migrator.env': body });
    try {
      const r = s.run('dry-run');
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, /PROVIDER_MIGRATE status=REFUSED reason=.*(runtime role|has no DATABASE_URL)/);
      assert.equal(s.read('envfiles'), null, 'docker run must not be reached');
      assertNoSecrets(r.out, 'stdout/stderr');
      assert.ok(!r.out.includes('STUB_OTHER_PW_475'), 'output leaked the other stub password');
    } finally { s.cleanup(); }
  }
});

test('refuses a relative or traversing env dir before contacting AWS', () => {
  for (const bad of ['relative/env', '/opt/kx/../env', '/opt/kx/env with space']) {
    const s = setup({ 'platform.env': ENV_PLATFORM });
    try {
      const r = s.run('dry-run', { KX_PROVIDER_MIGRATE_ENV_DIR: bad });
      assert.equal(r.status, 64, r.out);
      assert.equal(s.read('params.json'), null, 'aws must not be called');
    } finally { s.cleanup(); }
  }
});
