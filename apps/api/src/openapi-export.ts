import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Writes the provider service's committed OpenAPI document (`apps/api/openapi/kiorly-provider.v1.openapi.json`, paths include the `/api/v1` prefix). The
 * response-contract spec (test/openapi-contract.int.spec.ts) fails when this file drifts from the live routes. Regenerate: `npm run openapi:export -w apps/api`.
 */
export async function buildProviderOpenApiDocument() {
  process.env.JOBS_ENABLED = 'false';
  process.env.KIORLY_SERVICE_ROLE = 'provider';
  const { AppModule } = await import('./app.module');
  const { buildOpenApi, setupApp } = await import('./app.setup');
  const app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
  setupApp(app);
  await app.init();
  const doc = buildOpenApi(app);
  await app.close();
  return doc;
}

async function main() {
  const doc = await buildProviderOpenApiDocument();
  const out = join(__dirname, '..', 'openapi', 'kiorly-provider.v1.openapi.json');
  mkdirSync(join(__dirname, '..', 'openapi'), { recursive: true });
  writeFileSync(out, JSON.stringify(doc, null, 2) + '\n');
  console.log(`openapi: ${Object.keys(doc.paths).length} paths -> ${out}`);
}
if (require.main === module) void main();
