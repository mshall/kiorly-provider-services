import { INestApplication, Module } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createHarness, type BaseCtx } from '@kiorly/platform/test-kit';
import { OpsController } from '@kiorly/platform/ops/ops.controller';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PASSPORT_MAPR_READER } from '@kiorly/platform/ops/control-center-seat-assignment-passport';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { AVAILABILITY_DECISIONS } from '@kiorly/platform/common/ports/availability.port';
import { RECORDS_RELAY } from '@kiorly/platform/common/ports/records-relay.port';
import { MARKETPLACE_OWNED_ACCESS, MARKETPLACE_OWNED_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { signControlPlaneRequest, signWebhook } from '@kiorly/contracts';
import { AppModule } from '../src/app.module';
import { deniedTables } from '../src/marketplace-bridge/marketplace-bridge.module';
import { setupApp } from '../src/app.setup';
import { KiorlyClient } from '@kiorly/platform/kiorly-link/kiorly-public';
import { CatalogService } from '../src/catalog/catalog-public';
import { FakeKiorly } from './fake-kiorly';
import { FakePassportMaprReader } from '@kiorly/platform/test-kit/fake-passport-mapr-reader';
import { fakeMarketplaceAccess, fakeMarketplaceAvailability, fakeMarketplaceReads, fakeMarketplaceRecordsRelay, fakeMarketplaceReviewsPublic, fakeMarketplaceGrowthOwner } from './fake-marketplace';
import { seedDefaultPmaPolicies } from './pma-fixtures';

/** The provider's integration harness: the generic part (database, identity key, reset, tokens) comes from @kiorly/platform/test-kit; this file adds what is the provider's own. */
export const KIORLY_WEBHOOK_SECRET = 'kx_dev_webhook_secret';

/** The provider service plus the platform control console (admin routes of ops: payouts, reviews, timelines, liquidity), for suites that operate providers through it. */
@Module({ imports: [AppModule], controllers: [OpsController] })
class AppWithOps {}

export interface TestCtx extends BaseCtx {
  kiorly: FakeKiorly;
  passportMapr: FakePassportMaprReader;
  webhook(type: string, data: Record<string, unknown>, o?: { aggregateId?: string; eventId?: string; aggregateType?: string; badSig?: boolean }): Promise<request.Response>;
}
type Extra = Pick<TestCtx, 'kiorly' | 'passportMapr' | 'webhook'>;

/** `marketplaceDenied: true` binds MARKETPLACE_OWNED_READS/ACCESS to the bridge's own denial (every operation refused with 503, the standalone Business condition) instead of the database-backed fake. `devMarketGate: false` for suites that assert the pristine seed (no gate evidence, exact flag versions). `withOps: true` adds the platform control console. */
export async function createCtx(opts: { devMarketGate?: boolean; withOps?: boolean; marketplaceDenied?: boolean } = {}): Promise<TestCtx> {
  // Never the dev defaults (localhost:3100 / :3200): a partner server a developer happens to be running would answer the tests (WS5, 10 Dec 2026: a real lab refused the
  // test's booking and it was refunded). Unreachable by default; a suite that needs a partner starts a FakePartner, which sets its own URL.
  process.env.KIORLY_PHARMACY_BASE_URL ??= 'http://127.0.0.1:1';
  process.env.KIORLY_LAB_BASE_URL ??= 'http://127.0.0.1:1';
  return createHarness<Extra>(opts.withOps ? AppWithOps : AppModule, {
    devMarketGate: opts.devMarketGate,
    setupApp,
    before: async () => ({ kiorly: await new FakeKiorly().start(), passportMapr: new FakePassportMaprReader(), webhook: undefined as unknown as Extra['webhook'] }),
    // the marketplace is another service: its handles are test doubles (fake-marketplace.ts), the Passport reader a fake
    overrides: (b, x) => b
      .overrideProvider(PASSPORT_MAPR_READER).useValue(x.passportMapr)
      .overrideProvider(SVC.availability).useValue(fakeMarketplaceAvailability)
      .overrideProvider(SVC.growthOwner).useFactory({ factory: fakeMarketplaceGrowthOwner, inject: [PrismaService] })
      .overrideProvider(SVC.reviewsPublic).useFactory({ factory: fakeMarketplaceReviewsPublic, inject: [PrismaService] })
      .overrideProvider(AVAILABILITY_DECISIONS).useValue(fakeMarketplaceAvailability)
      .overrideProvider(RECORDS_RELAY).useFactory({ factory: fakeMarketplaceRecordsRelay, inject: [PrismaService] })
      .overrideProvider(MARKETPLACE_OWNED_READS).useFactory({ factory: opts.marketplaceDenied ? () => deniedTables('marketplaceReads') : fakeMarketplaceReads, inject: opts.marketplaceDenied ? [] : [PrismaService] })
      .overrideProvider(MARKETPLACE_OWNED_ACCESS).useFactory({ factory: opts.marketplaceDenied ? () => deniedTables('marketplaceAccess') : fakeMarketplaceAccess, inject: opts.marketplaceDenied ? [] : [PrismaService] }),
    after: (app: INestApplication, x) => {
      x.webhook = async (type, data, o = {}) => {
        const body = JSON.stringify({ eventId: o.eventId ?? `ev_${Math.random().toString(36).slice(2)}`, type, aggregateType: o.aggregateType ?? 'Appointment', aggregateId: o.aggregateId ?? 'apt_1', target: 'KIORLY', occurredAt: new Date().toISOString(), data });
        const s = signWebhook({ secret: o.badSig ? 'wrong' : KIORLY_WEBHOOK_SECRET, body, eventType: type });
        return request(app.getHttpServer()).post('/api/v1/webhooks/kiorly').set({ ...s.headers, 'content-type': 'application/json' }).send(body);
      };
    },
    // AH-C3 slice 2 (D-AR PMA): the integration database starts with the TEST-only country/product fixture rows so the
    // default-ON provider.market_availability_policy flag keeps existing standalone flows working (spec 7.4: no
    // Marketplace-mode row is seeded; Marketplace channels still answer to MarketService and the fake marketplace).
    onReset: async (app, x) => { x.kiorly.reset(); x.passportMapr.clear(); app.get(KiorlyClient).resetCircuit(); await seedDefaultPmaPolicies(app.get(PrismaService)); },
    onClose: (x) => x.kiorly.stop(),
  }) as Promise<TestCtx>;
}

/** HMAC-signed control-plane / product-key request headers. */
export function productHeaders(product: string, path: string, secret = 'ff_dev_secret_change_me', method = 'GET', body?: string) {
  const s = signControlPlaneRequest({ productKey: `ff_${product}_dev`, productSecret: secret, method, path, body });
  return s.headers;
}

export const hmacHex = (secret: string, raw: string) => createHmac('sha256', secret).update(raw).digest('hex');

/** Seed one LIVE provider and register it in Kiorly's fake; returns the provider id. */
export async function seedProvider(ctx: TestCtx, o: Parameters<typeof FakeKiorly.provider>[0] = {}) {
  const dto = FakeKiorly.provider(o);
  ctx.kiorly.providers.push(dto);
  await ctx.get(CatalogService).syncOnce();
  return dto.listingId as string;
}

export const futureSlot = (hours = 48) => {
  const s = new Date(Date.now() + hours * 3600_000);
  s.setUTCMinutes(0, 0, 0);
  return { startsAt: s.toISOString(), endsAt: new Date(s.getTime() + 30 * 60_000).toISOString() };
};
