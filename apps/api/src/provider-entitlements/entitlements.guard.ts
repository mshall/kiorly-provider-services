import { CanActivate, Injectable } from '@nestjs/common';
import { forbidden } from '@kiorly/platform/common/errors';

/** Same environment switch as the registry (code default OFF). Kept local so this lane touches no V5-A file. */
@Injectable()
export class ProviderEntitlementsGuard implements CanActivate {
  canActivate(): boolean {
    if (process.env.PROVIDER_DOMAINS_ENABLED !== 'true') throw forbidden('FEATURE_DISABLED', 'Provider domains are not enabled in this environment', { key: 'PROVIDER_DOMAINS_ENABLED' });
    return true;
  }
}
/** Environment name as the registry reads it (SITE_ENVIRONMENT). Unknown values are treated as local, which is the most restrictive for production behaviour. */
export const commercialEnv = (): 'local' | 'test' | 'pilot' | 'prod' => {
  const e = (process.env.SITE_ENVIRONMENT ?? 'local').toLowerCase();
  return e === 'test' || e === 'pilot' || e === 'prod' ? e : e === 'production' ? 'prod' : 'local';
};
