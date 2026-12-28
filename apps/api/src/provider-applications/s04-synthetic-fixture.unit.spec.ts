import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  S04_FIXTURE_ACTOR, S04_FIXTURE_APPLICATION, S04_FIXTURE_ORG_REF, S04_SYNTHETIC_PREFIX, assertS04FixtureEnvironment, isS04SyntheticRef, s04EvidenceRef,
} from './s04-synthetic-fixture';
import { parseS04FixtureArgs } from '../../scripts/s04-synthetic-fixture';

/** Q-447 (V22.5-D9 S04): synthetic markers, environment refusal and the structural rule that the fixture never performs the person decision. */
describe('S04 synthetic fixture (Q-447)', () => {
  it('every identifier the fixture writes is SYN- prefixed and carries no person data', () => {
    expect(S04_SYNTHETIC_PREFIX).toBe('SYN-');
    for (const v of [S04_FIXTURE_ORG_REF, S04_FIXTURE_ACTOR]) expect(isS04SyntheticRef(v)).toBe(true);
    expect(s04EvidenceRef('national_id')).toBe('obj://synthetic/SYN-S04/national_id');
    expect(Object.keys(S04_FIXTURE_APPLICATION).sort()).toEqual(['market', 'operatingMode', 'orgRef', 'organizationType', 'verticals']);
    expect(JSON.stringify(S04_FIXTURE_APPLICATION)).not.toMatch(/\d{6,}|name|phone|licence/i);
    for (const v of ['org_real', 'syn-lower', '', undefined, 42]) expect(isS04SyntheticRef(v)).toBe(false);
  });

  it('refuses production-like deployments and accepts the non-production ones', () => {
    for (const env of ['prod', 'pilot', 'PROD', 'Pilot']) expect(() => assertS04FixtureEnvironment({ KIORLY_ENV: env })).toThrow(/S04_FIXTURE_REFUSED/);
    for (const env of ['test', 'demo', 'dev', undefined]) expect(() => assertS04FixtureEnvironment({ KIORLY_ENV: env })).not.toThrow();
  });

  it('structural: the fixture source never decides, lapses or deletes (the privileged person decision is out of reach)', () => {
    const src = readFileSync(join(__dirname, 's04-synthetic-fixture.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const forbidden of [/decideTask/, /lapseCredential/, /\/decision/, /verifier\s*:/, /\bdelete(Many)?\s*\(/, /\$executeRaw/, /'VERIFIED'/]) expect(src).not.toMatch(forbidden);
    const cli = readFileSync(join(__dirname, '../../scripts/s04-synthetic-fixture.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const forbidden of [/decideTask/, /\bdelete(Many)?\s*\(/, /\$executeRaw/]) expect(cli).not.toMatch(forbidden);
  });

  it('CLI: status is the default and read-only; ensure and reset need an explicit flag; combinations and unknown flags are refused', () => {
    expect(parseS04FixtureArgs([])).toBe('status');
    expect(parseS04FixtureArgs(['--status'])).toBe('status');
    expect(parseS04FixtureArgs(['--ensure'])).toBe('ensure');
    expect(parseS04FixtureArgs(['--reset'])).toBe('reset');
    expect(() => parseS04FixtureArgs(['--ensure', '--reset'])).toThrow(/only one/);
    expect(() => parseS04FixtureArgs(['--decide'])).toThrow(/unknown argument/);
  });
});
