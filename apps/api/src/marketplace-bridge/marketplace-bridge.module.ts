import { Global, Module, type OnModuleInit, type Provider } from '@nestjs/common';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { MARKETPLACE_OWNED_ACCESS, MARKETPLACE_OWNED_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { VERSIONED_CONFIG } from '@kiorly/platform/common/ports/versioned-config.port';
import { AVAILABILITY_DECISIONS } from '@kiorly/platform/common/ports/availability.port';
import { RECORDS_RELAY } from '@kiorly/platform/common/ports/records-relay.port';
import { OPS_TRUST } from '@kiorly/platform/common/ports/ops-zone.port';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { isPortRemote } from '@kiorly/platform/service-ports/service-ports-public';
import { BRIDGED_HANDLES } from './marketplace-handles';
import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { degradedHandle, MARKETPLACE_HANDLE_UNAVAILABLE } from './degraded-handle';
import { providerAvailabilityHandle, type AvailabilityPrisma } from './provider-availability';
import { readProviderAvailabilitySnapshot, type AvailabilityPolicyPrisma } from '../provider-availability/availability-snapshot.reader';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { BOOKING_GROWTH } from '@kiorly/platform/common/ports/growth.port';
import { GROWTH_REVENUE } from '@kiorly/platform/common/ports/growth-revenue.port';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * Binds, inside the provider service, the tokens whose owner is the marketplace (or the platform kernel that the marketplace hosts). Where the marketplace serves
 * the thing over a signed port, `OwnerClientsModule` (service-ports, generated) binds the remote client and this module steps aside. Everything else is bound to a
 * degraded stand-in that fails closed with 503 MARKETPLACE_HANDLE_UNAVAILABLE, so the provider service starts and serves its own routes while the marketplace is
 * down or has not yet exposed a port. docs/SEPARATION_BRIDGE.md lists every binding and the condition to remove it.
 */
const deny = (what: string) => () => Promise.reject(new PortError(503, MARKETPLACE_HANDLE_UNAVAILABLE, `${what} is owned by the marketplace and not reachable from the provider service`));
/** A table view whose every operation is refused: used for MARKETPLACE_OWNED_READS / MARKETPLACE_OWNED_ACCESS while the marketplace port is not remote. */
const NOT_A_TABLE = new Set(['then', 'catch', 'finally', 'toJSON', 'constructor', 'asymmetricMatch']); // a view must never look like a promise or a serialisable value to Nest or Jest
export const deniedTables = (what: string) => new Proxy({}, { get: (_t, table) => (typeof table === 'string' && !NOT_A_TABLE.has(table) ? new Proxy(deny(`${what}.${table}`), { get: (_x, op) => (typeof op === 'string' && !NOT_A_TABLE.has(op) ? deny(`${what}.${table}.${op}`) : undefined), apply: () => new Proxy({}, { get: (_x, op) => (typeof op === 'string' && !NOT_A_TABLE.has(op) ? deny(`${what}.${table}.${op}`) : undefined) }) }) : undefined) });

const env = process.env;
const providers: Provider[] = [];
// When the marketplace serves its handles over the signed port (SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE=true) OwnerClientsModule binds the remote client for every EXPOSED key and
// this module binds no stand-in for it (a second binding would shadow or be shadowed depending on import order). Keys the marketplace does not expose over a wire (callbacks, plain functions:
// MARKETPLACE_LOCAL_ONLY_HANDLES) keep their local stand-in in every mode.
const handlesRemote = isPortRemote('service-handle-marketplace' as never, env);
const exposedRemotely = (key: string) => handlesRemote && SERVICE_HANDLE_EXPOSURE[key]?.zone === 'MARKETPLACE';
for (const [key, h] of Object.entries(BRIDGED_HANDLES)) if (key !== 'availability' && !exposedRemotely(key)) providers.push({ provide: h.token, useFactory: () => degradedHandle(key, h.methods) });
// AH-C3 slice 2 (D-AR PMA): standalone Business decides availability from its own policy store + supply fact instead of the denied marketplace stand-in.
// The kill switch provider.market_availability_policy=false restores the slice-1 supply-only answer inside the handle.
if (!exposedRemotely('availability')) {
  const avh = BRIDGED_HANDLES.availability;
  providers.push({
    provide: avh.token,
    useFactory: (prisma: PrismaService, flags: FlagsService) => providerAvailabilityHandle(prisma as unknown as AvailabilityPrisma, {
      flags,
      snapshot: () => readProviderAvailabilitySnapshot(prisma as unknown as AvailabilityPolicyPrisma),
    }),
    inject: [PrismaService, FlagsService],
  });
}
providers.push(
  { provide: SVC.policyNow, useValue: () => undefined },                  // live policy reader of the marketplace: callers fall back to their documented defaults when it answers nothing
  ...(exposedRemotely('versionedConfig') ? [] : [{ provide: VERSIONED_CONFIG, useFactory: () => degradedHandle('versionedConfig', { resolve: 'deny', createDraft: 'deny', submit: 'deny', approve: 'deny', reject: 'deny', activateDue: 'ignore', get: 'deny' }) }]),
  // growth attribution hooks of the marketplace: the booking proceeds without them (optional enrichment, never a gate)
  ...(exposedRemotely('bookingGrowth') ? [] : [{ provide: BOOKING_GROWTH, useFactory: () => degradedHandle('bookingGrowth', { onIntent: 'ignore', decide: 'empty', forConfirm: 'empty', fact: 'ignore', onCompleted: 'ignore' }) }]),
  ...(exposedRemotely('growthRevenue') ? [] : [{ provide: GROWTH_REVENUE, useFactory: () => degradedHandle('growthRevenue', { recordFromEvent: 'ignore' }) }]),
  ...(exposedRemotely('availabilityDecisions') ? [] : [{ provide: AVAILABILITY_DECISIONS, useFactory: () => degradedHandle('availabilityDecisions', { publicDecision: 'deny' }) }]),
  ...(exposedRemotely('recordsRelay') ? [] : [{ provide: RECORDS_RELAY, useFactory: () => degradedHandle('recordsRelay', { prescriptionForOrder: 'deny', storeLabResult: 'deny' }) }]),
  { provide: OPS_TRUST, useFactory: () => degradedHandle('opsTrust', { queue: 'deny', resolve: 'deny', complaints: 'deny', resolveComplaint: 'deny' }) },
);
if (!isPortRemote('owner-read-marketplace' as never, env)) {
  providers.push({ provide: MARKETPLACE_OWNED_READS, useValue: deniedTables('marketplaceReads') }, { provide: MARKETPLACE_OWNED_ACCESS, useValue: deniedTables('marketplaceAccess') });
}
const exportsList = providers.map((p) => (p as { provide: unknown }).provide as never);

/**
 * Marketplace-owned READ models whose absence is a documented, harmless default of the reader (not a decision): `MarketOnboardingPlan` only narrows the list of
 * specialties a market offers, and "no published plan" already means "the default list" for every market without one. While the marketplace does not serve the
 * read port, the provider answers "no plan" so catalogue search keeps working; once the port is remote the remote reader is used (local readers win, so none is
 * registered then). Every other marketplace read stays refused (ZONE_READ_UNAVAILABLE, 503).
 */
const NO_ROWS = { findUnique: async () => null, findFirst: async () => null, findMany: async () => [], count: async () => 0 };

@Global()
@Module({ providers, exports: exportsList })
export class MarketplaceBridgeModule implements OnModuleInit {
  constructor(private readonly zoneReads: ZoneReads) {}
  onModuleInit(): void {
    if (!isPortRemote('owner-read-marketplace' as never, env)) this.zoneReads.provide('MarketOnboardingPlan', NO_ROWS as never);
  }
}
