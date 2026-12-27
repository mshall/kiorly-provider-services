import { createServer, type Server } from 'node:http';
import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // the local bindings only need the injection token; the real service pulls ESM-only Nest into a unit run
import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { BOOKING_EVENT_READS, PROVIDER_DIRECTORY_READS, PROVIDER_INDEX_WRITES, READ_OPS, type BookingEventReads, type ProviderDirectoryReads, type ProviderIndexWritePort } from '@kiorly/platform/common/ports/owner-reads.port';
import { OWNER_READ_PROVIDERS, OWNER_READ_PROVIDERS_2, OWNER_READ_TOKENS, OWNER_READ_TOKENS_2 } from '../booking/owner-reads.providers';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { HttpPortTransport } from '@kiorly/platform/service-ports/http-port-transport';
import { MemoryPortStateStore } from '@kiorly/platform/service-ports/port-state-store';
import { PortRegistry } from '@kiorly/platform/service-ports/port-registry';
import { PortServerController } from '@kiorly/platform/service-ports/port-server';
import { OwnerPortHandlers } from '@kiorly/platform/service-ports/owner-port-handlers';
import { OwnerPortRemote, remoteBookingEventReads, remoteProviderDirectoryReads, remoteProviderIndexWrites } from '@kiorly/platform/service-ports/owner-port-clients';
import { OwnerClientsModule } from '@kiorly/platform/service-ports/owner-clients.module';
import { ServicePortsModule } from '@kiorly/platform/service-ports/service-ports.module';
import { PORT_DEFS } from '@kiorly/platform/service-ports/port-definitions';
import { isPortRemote, isPortServed } from '@kiorly/platform/service-ports/port-config';
import { encodeWire } from '@kiorly/platform/service-ports/port-wire-codec';
import { signPortRequest } from '@kiorly/platform/service-ports/port-signing';

const SECRET = 'owner-token-ports-pair-secret-0123456789abcdef-xyz';
const PORTS = ['owner-booking-event-reads', 'owner-provider-directory-reads', 'owner-provider-index-writes'] as const;
const SERVED = ['OWNER_BOOKING_EVENT_READS', 'OWNER_PROVIDER_DIRECTORY_READS', 'OWNER_PROVIDER_INDEX_WRITES'];

describe('DI switch: the local binding is the default, the signed HTTP client takes over per remote flag', () => {
  const transportCall = jest.fn();
  const fakeTransport = { call: transportCall } as unknown as HttpPortTransport;

  const delegate = (over: Record<string, jest.Mock> = {}) => ({
    findMany: jest.fn(async () => [{ id: 'local' }]), findFirst: jest.fn(async () => null), findUnique: jest.fn(async () => null), count: jest.fn(async () => 0), groupBy: jest.fn(async () => []), aggregate: jest.fn(async () => ({ _count: 0 })),
    updateMany: jest.fn(async () => ({ count: 0 })), ...over,
  });
  const freshPrisma = () => ({
    bookingEvent: delegate({ findMany: jest.fn(async () => [{ id: 'be-local' }]) }),
    provider: delegate({ findUnique: jest.fn(async () => ({ id: 'p-local' })), count: jest.fn(async () => 2), updateMany: jest.fn(async () => ({ count: 5 })) }),
  });
  type FakePrisma = ReturnType<typeof freshPrisma>;

  /** A caller module of the marketplace zone: it injects the three tokens, exactly as growth / passport / public-site services do. */
  @Injectable()
  class Consumer {
    constructor(
      @Inject(BOOKING_EVENT_READS) readonly events: BookingEventReads,
      @Inject(PROVIDER_DIRECTORY_READS) readonly directory: ProviderDirectoryReads,
      @Inject(PROVIDER_INDEX_WRITES) readonly index: ProviderIndexWritePort,
    ) {}
  }
  @Module({ providers: [Consumer], exports: [Consumer] })
  class ConsumerModule {}

  let localPrisma: FakePrisma;
  @Global()
  @Module({
    providers: [{ provide: PrismaService, useFactory: () => localPrisma }, ZoneReads, ...OWNER_READ_PROVIDERS, ...OWNER_READ_PROVIDERS_2],
    exports: [PrismaService, ZoneReads, ...OWNER_READ_TOKENS, ...OWNER_READ_TOKENS_2], // PrismaService: OwnerAccessOutbox (DS-5f durable outbox) injects it
  })
  class LocalOwnerModule {}
  @Global()
  @Module({ providers: [{ provide: HttpPortTransport, useValue: fakeTransport }], exports: [HttpPortTransport] })
  class FakeTransportModule {}

  const baseEnv = { SEPARATION_PORT_SECRET: SECRET, SEPARATION_PEER_PROVIDER_URL: 'http://provider.test', SEPARATION_PORT_CALLER: 'marketplace' };
  const build = async (env: Record<string, string | undefined>, prisma: FakePrisma) => {
    localPrisma = prisma;
    const ref = await Test.createTestingModule({ imports: [OwnerClientsModule.register(env), LocalOwnerModule, ConsumerModule] })
      .overrideModule(ServicePortsModule).useModule(FakeTransportModule)
      .compile();
    return { ref, consumer: ref.get(Consumer) };
  };
  beforeEach(() => jest.clearAllMocks());

  it('flags OFF: the injected tokens are the local readOnlyView / provider bindings and no HTTP transport is touched', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build(baseEnv, prisma);
    expect(await consumer.events.findMany({ where: { id: 'b1' } })).toEqual([{ id: 'be-local' }]);
    expect(prisma.bookingEvent.findMany).toHaveBeenCalledWith({ where: { id: 'b1' } });
    expect(await consumer.directory.findUnique({ where: { id: 'p1' } })).toEqual({ id: 'p-local' });
    expect(await consumer.directory.count()).toBe(2);
    expect(await consumer.index.updateMany({ where: { id: 'p1' }, data: { nextSlotAt: null } } as never)).toEqual({ count: 5 });
    expect(prisma.provider.updateMany).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { nextSlotAt: null } });
    expect(Object.keys(consumer.events).sort()).toEqual([...READ_OPS].sort());
    expect(transportCall).not.toHaveBeenCalled();
    await ref.close();
  });

  it('each token switches independently: BOOKING_EVENT_READS remote leaves the other two on their local bindings', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build({ ...baseEnv, SEPARATION_PORT_OWNER_BOOKING_EVENT_READS_REMOTE: 'true' }, prisma);
    transportCall.mockResolvedValueOnce(encodeWire([{ id: 'be-remote', startsAt: new Date('2026-12-21T09:00:00.000Z') }]));
    const rows = await consumer.events.findMany({ where: { id: 'b1' } });
    expect(rows).toEqual([{ id: 'be-remote', startsAt: new Date('2026-12-21T09:00:00.000Z') }]); // wire codec restores the Date
    expect(transportCall).toHaveBeenCalledWith(PORT_DEFS['owner-booking-event-reads'], 'findMany', { args: { where: { id: 'b1' } } }, undefined);
    expect(prisma.bookingEvent.findMany).not.toHaveBeenCalled();
    expect(await consumer.directory.count()).toBe(2);
    expect(prisma.provider.count).toHaveBeenCalled();
    expect(await consumer.index.updateMany({ where: { id: 'p1' }, data: { nextSlotAt: null } } as never)).toEqual({ count: 5 });
    expect(prisma.provider.updateMany).toHaveBeenCalled();
    await ref.close();
  });

  it('PROVIDER_DIRECTORY_READS remote: the remote read view decodes the answer and encodes args on the way out', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build({ ...baseEnv, SEPARATION_PORT_OWNER_PROVIDER_DIRECTORY_READS_REMOTE: 'true' }, prisma);
    transportCall.mockResolvedValueOnce(encodeWire({ id: 'p-remote', createdAt: new Date('2026-01-01T00:00:00.000Z') }));
    const row = await consumer.directory.findUnique({ where: { createdAt: { gte: new Date('2025-12-01T00:00:00.000Z') } } } as never);
    expect(row).toEqual({ id: 'p-remote', createdAt: new Date('2026-01-01T00:00:00.000Z') });
    const [def, op, input, key] = transportCall.mock.calls[0]!;
    expect(def.name).toBe('owner-provider-directory-reads'); expect(op).toBe('findUnique');
    expect(input).toEqual({ args: encodeWire({ where: { createdAt: { gte: new Date('2025-12-01T00:00:00.000Z') } } }) }); // Dates travel tagged; the owner decodes them (contract test above)
    expect(key).toBeUndefined(); // a read carries no idempotency key
    expect(prisma.provider.findUnique).not.toHaveBeenCalled();
    await ref.close();
  });

  it('PROVIDER_INDEX_WRITES remote: a signed updateMany with an idempotency key, and the local updateMany is not run', async () => {
    const prisma = freshPrisma();
    const { ref, consumer } = await build({ ...baseEnv, SEPARATION_PORT_OWNER_PROVIDER_INDEX_WRITES_REMOTE: 'true' }, prisma);
    transportCall.mockResolvedValueOnce(encodeWire({ count: 4 }));
    const args = { where: { id: { in: ['p1', 'p2'] } }, data: { nextSlotAt: null, updatedAt: new Date('2026-12-20T10:00:00.000Z') } };
    expect(await consumer.index.updateMany(args as never)).toEqual({ count: 4 });
    const [def, op, input, key] = transportCall.mock.calls[0]!;
    expect(def.name).toBe('owner-provider-index-writes'); expect(op).toBe('updateMany');
    expect(input).toEqual({ args: encodeWire(args) }); // the Date went over the wire tagged and was decoded by the owner in the contract test
    expect(key).toMatch(/^provider-index:updateMany:/);
    expect(prisma.provider.updateMany).not.toHaveBeenCalled();
    await ref.close();
  });
});
