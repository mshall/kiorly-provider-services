import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIORLY_DEV_SECRET_DEFAULTS, assertProductionSecrets } from '@kiorly/platform/common/security';
import { PROVIDER_OWNED_SECRETS, assertProviderProductionSecrets } from './production-secrets-scope';

const ALL_SEVEN = Object.keys(KIORLY_DEV_SECRET_DEFAULTS);
const OWNED = [...PROVIDER_OWNED_SECRETS];
const EXPECTED = ['FIELD_ENCRYPTION_KEY', 'KIORLY_CLIENT_SECRET', 'KIORLY_WEBHOOK_SECRET', 'KIORLY_RECORD_SHARE_HMAC_SECRET'];
const FOREIGN_OF_SEVEN = ALL_SEVEN.filter((n) => !EXPECTED.includes(n));

const strong = (k: string): string => `prod-owned-${k.toLowerCase().replace(/_/g, '')}-9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d`;
const prodEnv = (names: string[], extra: Record<string, string> = {}): Record<string, string> => ({
  NODE_ENV: 'production',
  ...Object.fromEntries(names.map((k) => [k, strong(k)])),
  ...extra,
});

describe('Q-773 Provider ownedSecrets boot guard adoption (names only, no values read from real env)', () => {
  it('pins the exact Provider-owned list: frozen, unique, all known BC guard names, no foreign names of the seven', () => {
    expect(OWNED.slice().sort()).toEqual(EXPECTED.slice().sort());
    expect(new Set(OWNED).size).toBe(OWNED.length);
    expect(Object.isFrozen(PROVIDER_OWNED_SECRETS)).toBe(true);
    for (const n of OWNED) expect(ALL_SEVEN).toContain(n);
    for (const f of ['PSP_FAKE_WEBHOOK_SECRET', 'RX_VERIFY_HMAC_SECRET', 'WHATSAPP_WEBHOOK_SECRET']) expect(OWNED).not.toContain(f);
  });

  it('production boot passes with ONLY Provider owned secrets set and the foreign four unset (unscoped legacy call refuses the same env)', () => {
    const env = prodEnv(OWNED);
    for (const f of FOREIGN_OF_SEVEN) expect(f in env).toBe(false);
    expect(() => assertProviderProductionSecrets(env)).not.toThrow();
    expect(() => assertProductionSecrets(env)).toThrow();
  });

  it('every declared owned secret refuses boot when missing, blank or at its published dev default — also under business-only profile (no exemption)', () => {
    const base = prodEnv(OWNED, { KIORLY_DEPLOYMENT_PROFILE: 'business-only', PAYMENT_MODE: 'real' });
    for (const name of OWNED) {
      const missing = { ...base }; delete missing[name];
      expect(() => assertProviderProductionSecrets(missing)).toThrow(name);
      expect(() => assertProviderProductionSecrets({ ...base, [name]: '   ' })).toThrow(name);
      try {
        assertProviderProductionSecrets({ ...base, [name]: KIORLY_DEV_SECRET_DEFAULTS[name] });
        throw new Error('expected refusal');
      } catch (e) {
        const msg = (e as Error).message;
        expect(msg).toContain(name);
        expect(msg).not.toContain(KIORLY_DEV_SECRET_DEFAULTS[name]);
      }
    }
  });

  it('a foreign partner-owned secret at a dev/placeholder value still refuses boot even though omitted from ownedSecrets', () => {
    for (const [name, value] of [['KIORLY_LAB_CLIENT_SECRET', 'foreign-lab-change_me-sentinel-112233'], ['KIORLY_PHARMACY_CLIENT_SECRET', 'foreign-pharm-change_me-sentinel-445566']] as const) {
      let msg = '';
      try { assertProviderProductionSecrets({ ...prodEnv(OWNED), [name]: value }); } catch (e) { msg = (e as Error).message; }
      expect(msg).toContain(name);
      expect(msg).not.toContain(value);
    }
  });

  it('error messages carry variable names only and never secret values (placeholder-sentinel value check)', () => {
    const sentinel = 'SENTINEL-SECRET-VALUE-998877_change_me_END';
    let msg = '';
    try { assertProviderProductionSecrets({ ...prodEnv(OWNED), KIORLY_WEBHOOK_SECRET: sentinel }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain('KIORLY_WEBHOOK_SECRET');
    expect(msg).not.toContain('SENTINEL-SECRET-VALUE-998877');
    expect(msg).not.toContain(sentinel);
  });

  it('local development environment is unchanged (non-production passes)', () => {
    expect(() => assertProviderProductionSecrets({ NODE_ENV: 'development' })).not.toThrow();
  });

  it('provider-bootstrap.ts calls the scoped helper once and no bare unscoped assertProductionSecrets call', () => {
    const src = readFileSync(join(__dirname, 'provider-bootstrap.ts'), 'utf8');
    expect(src).toContain("import { assertProviderProductionSecrets } from './production-secrets-scope';");
    expect(src.split('assertProviderProductionSecrets(').length - 1).toBe(1);
    expect(src).not.toContain('assertProductionSecrets');
  });
});
