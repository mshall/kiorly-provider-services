import { INestApplication, ValidationPipe } from '@nestjs/common';
import { StrictOpsValidationPipe, strictDtoMiddleware } from '@kiorly/platform/common/strict-dto';
import { RejectNulBytesPipe } from '@kiorly/platform/common/reject-nul-bytes.pipe';
import { plansPublicCors, siteFlagsCors } from './site-plans/site-plans-public';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { INTAKE_MAX_BODY_BYTES } from '@kiorly/contracts';
import { json as expressJson } from 'express';
import { ProviderExceptionsFilter } from './marketplace-bridge/port-error.filter';

export const API_PREFIX = 'api/v1';
/** Public growth and widget endpoints take small JSON only (events, touches, consent, referral, assignments): 32 KiB, enforced while streaming (also without Content-Length). Vault uploads keep the global 8 MB. */
export const GROWTH_PUBLIC_BODY_LIMIT_BYTES = 32 * 1024;
export const GROWTH_PUBLIC_BODY_PREFIXES: readonly string[] = [`/${API_PREFIX}/growth/v1`, `/${API_PREFIX}/widget/v1`, `/${API_PREFIX}/public/provider-sites/journey`];

export function setupApp(app: INestApplication) {
  // GRW-P1-H: well-known app-link files and the mobile web fallback pages live at the host root (they must be served without a path prefix)
  app.setGlobalPrefix(API_PREFIX, { exclude: ['.well-known/apple-app-site-association', '.well-known/assetlinks.json', '.well-known/security.txt', 'r/:code', 'q/:code', 'a/:id', 'appointment/:id'] });
  // public partner intake: refuse oversized bodies BEFORE they are parsed (the global JSON limit is 8 MB for vault uploads)
  (app as unknown as { use?: (p: string, f: (req: any, res: any, next: () => void) => void) => void }).use?.(`/${API_PREFIX}/partners/v1/connection-requests`, (req, res, next) => {
    const len = Number(req.headers?.['content-length'] ?? 0);
    if (req.method === 'POST' && len > INTAKE_MAX_BODY_BYTES) { res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' }); return; }
    next();
  });
  // GRW-P3 hardening: a small JSON bound for the public growth endpoints, parsed BEFORE the global 8 MB parser (which then skips the already-parsed body); rawBody is kept for the HMAC and size checks
  const use = (app as unknown as { use?: (p: string, ...f: unknown[]) => void }).use;
  for (const prefix of GROWTH_PUBLIC_BODY_PREFIXES) {
    use?.call(app, prefix,
      expressJson({ limit: GROWTH_PUBLIC_BODY_LIMIT_BYTES, verify: (req: any, _res: unknown, buf: Buffer) => { req.rawBody = buf; } }),
      (err: any, _req: unknown, res: any, next: (e?: unknown) => void) => {
        if (err?.type === 'entity.too.large') { res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' }); return; }
        next(err);
      });
  }
  // public plans (Kiorly site, read-only GET): its own CORS rule, same site origin
  use?.call(app, `/${API_PREFIX}/public/plans`, plansPublicCors());
  use?.call(app, `/${API_PREFIX}/flags/effective`, siteFlagsCors());
  // vault uploads are JSON/base64 (<= VAULT_MAX_BYTES 5 MB => ~6.7 MB); rawBody (webhook HMAC) is preserved by Nest's parser options
  (app as unknown as { useBodyParser?: (t: string, o: object) => void }).useBodyParser?.('json', { limit: '8mb' });
  // MSG-REAL: Amazon SNS posts its notifications (SES bounces, complaints, subscription confirmations) as Content-Type text/plain; the raw body is needed for the credential / signature check
  (app as unknown as { useBodyParser?: (t: string, o: object) => void }).useBodyParser?.('text', { type: 'text/plain', limit: '1mb' });
  // org-onboarding quarantine uploads: raw bytes (SQL dumps up to 50 MB, scanned and size-checked per kind in the service)
  (app as unknown as { useBodyParser?: (t: string, o: object) => void }).useBodyParser?.('raw', { type: 'application/octet-stream', limit: '52mb' });
  app.use(strictDtoMiddleware);
  app.useGlobalPipes(new RejectNulBytesPipe(), new StrictOpsValidationPipe());
  app.useGlobalFilters(new ProviderExceptionsFilter());
  return app;
}

/**
 * Query parameters that are genuinely mandatory. `@Query('x') x?: string` carries no optionality metadata, so without this
 * Nest swagger marks EVERY inline query param required:true (which broke generated clients). Anything not listed is optional.
 */
export const REQUIRED_QUERY_PARAMS: Record<string, string[]> = {
  'get /api/v1/rx/verify': ['t'],
  'get /api/v1/control/v1/flags/snapshot': ['product'],
  'get /api/v1/dev/channels/whatsapp/conversation': ['phone'],
  'get /api/v1/providers/{id}/slots': ['typeId'],
  'get /api/v1/lab/slots': ['labId'],
};

export function buildOpenApi(app: INestApplication) {
  const cfgDoc = new DocumentBuilder()
    .setTitle('Kiorly API').setDescription('Kiorly provider services API. Identity: Kiorly Passport (OIDC). Errors: { code, message, ...extra }. Flag OFF => 403 FEATURE_DISABLED {key, scope}.')
    .setVersion('1.0.0').addBearerAuth().build();
  const doc = SwaggerModule.createDocument(app, cfgDoc);
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item as Record<string, any>)) {
      const required = REQUIRED_QUERY_PARAMS[`${method} ${path}`] ?? [];
      for (const prm of op?.parameters ?? []) if (prm.in === 'query') prm.required = required.includes(prm.name);
    }
  }
  return doc;
}
