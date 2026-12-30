import { assertProductionSecrets, insecureProductionSecrets, KIORLY_DEV_SECRET_DEFAULTS, PROFILE_SCOPED_SECRETS } from '@kiorly/platform/common/security';

/**
 * Q-773 (C2, Q-372 R7): the BC production boot-guard names the Provider service owns and reads at runtime. Names only, never values.
 * Derived from code readers and the workspace per-service owner map (`allowedIn` and `provider.env.template`):
 * - FIELD_ENCRYPTION_KEY: `cfg().fieldKey` readers (widget token, provider-domains challenge, provider-sites config, telemedicine video).
 * - KIORLY_CLIENT_SECRET: `HttpVerticalAdapter` (`verticals-http.adapter.ts`) `kiorlyClientSecret` for Clinic calls.
 * - KIORLY_WEBHOOK_SECRET: `survey.service.ts` reads `cfg().kiorlyWebhookSecret`.
 * - KIORLY_RECORD_SHARE_HMAC_SECRET: lab consent tokens (`lab.service.ts`, `lab-order-relay.service.ts` -> `consentTokenFor` -> `cfg().recordShareSecret`).
 * `PSP_FAKE_WEBHOOK_SECRET` is NOT in this unconditional list because `provider.env.template` and owner-map `allowedIn` assign it to
 * `platform` only, so real-payment deployments do not receive it. However Provider mounts BC `PayModule` (`app.module.ts`) and BC
 * `FakePspAdapter` reads `cfg().pspFakeSecret` on non-real payment modes — so `assertProviderProductionSecrets` below keeps the legacy
 * `PROFILE_SCOPED_SECRETS` conditional requirement for that mode (Q-773 review B1 fix). No secret values are ever read or logged.
 * Deliberately NOT owned here: `RX_VERIFY_HMAC_SECRET` and `WHATSAPP_WEBHOOK_SECRET` (owner `marketplace`, `allowedIn` excludes provider,
 * 0 readers in Provider code, absent from provider.env.template).
 */
export const PROVIDER_OWNED_SECRETS: readonly string[] = Object.freeze([
  'FIELD_ENCRYPTION_KEY',
  'KIORLY_CLIENT_SECRET',
  'KIORLY_WEBHOOK_SECRET',
  'KIORLY_RECORD_SHARE_HMAC_SECRET',
]);

/** Boot secret check of the Provider service: scoped `ownedSecrets` plus legacy conditional fake-PSP secret check for non-real payment modes. */
export function assertProviderProductionSecrets(env: Record<string, string | undefined> = process.env): void {
  assertProductionSecrets(env, { ownedSecrets: PROVIDER_OWNED_SECRETS });
  if (PROFILE_SCOPED_SECRETS.PSP_FAKE_WEBHOOK_SECRET(env)) {
    const bad = insecureProductionSecrets(env, { PSP_FAKE_WEBHOOK_SECRET: KIORLY_DEV_SECRET_DEFAULTS.PSP_FAKE_WEBHOOK_SECRET });
    if (bad.length) throw new Error('Refusing to start outside local development with missing or published dev secrets: PSP_FAKE_WEBHOOK_SECRET (set a real value for non-real payment mode)');
  }
}
