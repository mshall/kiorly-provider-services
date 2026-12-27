// AH-C2 WS1: contract test for the owner-aware derive-schema closure (provider #73).
// Runs the real script in --check mode: the committed schema must equal the derived one, and the
// derived count must stay at the owner-aware closure result (275 models, 122 provider-owned; W158 ProviderIntakeNonce is one +1 and the F-01 PartnerRegistration owner move (marketplace 534) the next; +1 GrowthActivityPolicyVersion from platform 0.16.0 (W433 ops move, DeepSeek pin 155)).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('derive-schema --check: schema is the owner-aware closure output (275 models, 122 provider-owned; W158 ProviderIntakeNonce, the F-01 PartnerRegistration owner move and GrowthActivityPolicyVersion (0.16.0) are the +1s)', () => {
  const out = execFileSync(process.execPath, ['scripts/derive-schema.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /--check: OK 275 models \(122 provider-owned\)/);
});
