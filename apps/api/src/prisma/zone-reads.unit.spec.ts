import { describe, expect, it } from '@jest/globals';
import { ServiceUnavailableException } from '@nestjs/common';
import { BookingZoneReads } from '../booking/booking-zone-reads';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { zoneReadsOver } from '@kiorly/platform/prisma/zone-reads.test-support';

/** Boundary rule R4: shared code reads zone-owned tables through the ZoneReads port. FIXTURE_TESTED (no database). */
describe('ZoneReads (R4 read port)', () => {
  it('answers 503 for a table whose owning zone registered no reader', () => {
    const reads = new ZoneReads();
    expect(reads.has('BookingIntent')).toBe(false);
    expect(() => reads.of('BookingIntent')).toThrow(ServiceUnavailableException);
  });

  it('hands back exactly the reader the owner registered, and the last registration wins', async () => {
    const reads = new ZoneReads();
    const first = { count: async () => 1 } as never;
    const second = { count: async () => 2 } as never;
    reads.provide('Lead', first);
    expect(reads.of('Lead')).toBe(first);
    reads.provide('Lead', second);
    expect(await reads.of('Lead').count()).toBe(2);
  });

  it('owner adapters register the owner own delegate on module init (same queries, same results as a direct call)', async () => {
    const reads = new ZoneReads();
    const calls: unknown[] = [];
    const prisma = {
      bookingIntent: { findMany: async (a: unknown) => { calls.push(a); return [{ id: 'b1' }]; } },
    } as unknown as PrismaService;
    new BookingZoneReads(prisma, reads).onModuleInit();
    const args = { where: { status: 'CONFIRMED' }, take: 5 };
    expect(await reads.of('BookingIntent').findMany(args)).toEqual([{ id: 'b1' }]);
    expect(calls).toEqual([args]);
    expect(reads.has('BookingIntent')).toBe(true);
    expect(reads.has('Lead')).toBe(false);
  });

  it('the test seam registers only the delegates the fake database has', () => {
    const reads = zoneReadsOver({ lead: { count: async () => 3 } });
    expect(reads.has('Lead')).toBe(true);
    expect(reads.has('Provider')).toBe(false);
  });
});
