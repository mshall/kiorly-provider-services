import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { buildOpenApi, setupApp } from './app.setup';
import { cfg } from '@kiorly/platform/common/config';
import { assertHostConfig } from '@kiorly/platform/common/hosts';
import { installProcessSafetyNet } from '@kiorly/platform/common/outbound-http';
import { installJobScheduler } from '@kiorly/platform/common/job-scheduler';
import { bootChannelConfig } from '@kiorly/platform/channel-config/channel-config-public';
import { logProviderStartup } from '@kiorly/platform/common/providers/startup';
import { applyHttpHardening, corsOptions, swaggerEnabled } from '@kiorly/platform/common/security';
import { assertProviderProductionSecrets } from './production-secrets-scope';
import { assertPortTransportConfig } from '@kiorly/platform/service-ports/service-ports-public';
import { installGracefulShutdown, installReadinessGuard } from './common/graceful-shutdown';

/**
 * Start-up of the provider service: own database (DATABASE_URL), own configuration, signed HTTP ports to the marketplace and the platform. Fail-closed checks first
 * (configuration, secrets, port transport), then the Nest application. The marketplace being down never prevents the start: its handles are degraded stand-ins.
 */
export async function bootstrapProvider() {
  process.env.KIORLY_SERVICE_ROLE = 'provider';
  installProcessSafetyNet();
  installJobScheduler();
  await bootChannelConfig();
  logProviderStartup();
  assertHostConfig();
  assertPortTransportConfig(); // fail closed: a remote port without a peer URL or signing secret stops the start (names only in the message)
  assertProviderProductionSecrets();
  const { AppModule } = await import('./app.module'); // after the checks: the module graph reads the port configuration at import time
  const app = await NestFactory.create(AppModule, { rawBody: true });
  setupApp(app);
  applyHttpHardening(app);
  installReadinessGuard(app); // W560: /health/ready answers 503 once SIGTERM arrives
  app.enableCors(corsOptions());
  if (swaggerEnabled()) SwaggerModule.setup('api/docs', app, buildOpenApi(app));
  await app.listen(cfg().port);
  (app.getHttpServer() as import('http').Server).on('clientError', (err, socket) => {
    if (socket.writable && !socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else socket.destroy();
  });
  installGracefulShutdown(app); // W560: SIGTERM / SIGINT drain in-flight work, close the pools, exit 0 (docker stop used to end in 137)
  console.log(`Kiorly provider service listening on :${cfg().port}/api/v1`);
  return app;
}

export function runProvider() {
  bootstrapProvider().catch((e) => { console.error(`FATAL: the provider service failed to start: ${(e as Error)?.message ?? e}`); process.exit(1); });
}
