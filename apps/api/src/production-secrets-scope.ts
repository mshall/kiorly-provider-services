import { assertProductionSecrets } from '@kiorly/platform/common/security';

/**
 * Q-773 (C2, Q-372 R7): the BC production boot-guard names the Provider service owns and reads at runtime. Names only, never values.
 * Derived from code readers and the workspace per-service owner map (`allowedIn` and `provider.env.template`):
 * - FIELD_ENCRYPTION_KEY: `cfg().fieldKey` readers (widget token, provider-domains challenge, provider-sites config, telemedicine video).
 * - KIORLY_CLIENT_SECRET: `HttpVerticalAdapter` (`verticals-http.adapter.ts`) `kiorlyClientSecret` for Clinic calls.
 * - KIORLY_WEBHOOK_SECRET: `survey.service.ts` reads `cfg().kiorlyWebhookSecret`.
 * - KIORLY_RECORD_SHARE_HMAC_SECRET: lab consent tokens (`lab.service.ts`, `lab-order-relay.service.ts` -> `consentTokenFor` -> `cfg().recordShareSecret`).
 * Deliberately NOT owned here: `PSP_FAKE_WEBHOOK_SECRET` (owner `platform`, `allowedIn` excludes provider, 0 readers, absent from provider.env.template),
 * `RX_VERIFY_HMAC_SECRET` and `WHATSAPP_WEBHOOK_SECRET` (owner `marketplace`, `allowedIn` excludes provider, 0 readers, absent from provider.env.template).
 */
export const PROVIDER_OWNED_SECRETS: readonly string[] = Object.freeze([
  'FIELD_ENCRYPTION_KEY',
  'KIORLY_CLIENT_SECRET',
  'KIORLY_WEBHOOK_SECRET',
  'KIORLY_RECORD_SHARE_HMAC_SECRET',
]);

/** Boot secret check of the Provider service: BC `assertProductionSecrets` with this service's explicit `ownedSecrets` list. */
export function assertProviderProductionSecrets(env: Record<string, string | undefined> = process.env): void {
  assertProductionSecrets(env, { ownedSecrets: PROVIDER_OWNED_SECRETS });
}
