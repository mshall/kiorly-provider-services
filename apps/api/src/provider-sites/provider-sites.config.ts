import { createHmac } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';

/** Environment switch (code default OFF). The engine has no HTTP surface in V6-B: lane V6-C ("My Website") and the renderer lane (V5-B) call the service. */
export const PROVIDER_SITES_VAR = 'PROVIDER_SITES_ENABLED';
export const providerSitesOn = (): boolean => process.env[PROVIDER_SITES_VAR] === 'true';
/** Preview-link signing secrets derived from the field key (current first). `PROVIDER_SITES_PREVIEW_SECRETS` may add previous ones during rotation. */
export function previewSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const derived = createHmac('sha256', Buffer.from(cfg().fieldKey, 'base64')).update('provider-sites:preview:v1').digest('base64url');
  return [derived, ...(env.PROVIDER_SITES_PREVIEW_SECRETS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];
}
