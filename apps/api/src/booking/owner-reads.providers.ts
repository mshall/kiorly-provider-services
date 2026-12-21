import type { Provider } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { BOOKING_EVENT_READS, BOOKING_INTENT_READS, PROVIDER_DIRECTORY_READS, READ_OPS, readOnlyView } from '@kiorly/platform/common/ports/owner-reads.port';

/** Bindings of the R2 read ports for the tables the booking core owns (BookingIntent, BookingEvent, Provider). Marketplace zone code injects the tokens; it never touches these delegates. */
export const OWNER_READ_PROVIDERS: Provider[] = [
  { provide: BOOKING_INTENT_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readOnlyView(p.bookingIntent, READ_OPS) },
  { provide: BOOKING_EVENT_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readOnlyView(p.bookingEvent, READ_OPS) },
  { provide: PROVIDER_DIRECTORY_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readOnlyView(p.provider, READ_OPS) },
];
export const OWNER_READ_TOKENS = [BOOKING_INTENT_READS, BOOKING_EVENT_READS, PROVIDER_DIRECTORY_READS];

import { BOOKING_INTENT_TX, PROVIDER_INDEX_WRITES, PROVIDER_OWNED_DELEGATES, PROVIDER_OWNED_READS, readViews, type BookingIntentTxPort, type OwnerTx, type ProviderIndexWritePort } from '@kiorly/platform/common/ports/owner-reads.port';

/** Batch 2: the PROVIDER-owned tables as one read view per delegate, the transaction-aware BookingIntent port and the provider slot-index write port. */
export const OWNER_READ_PROVIDERS_2: Provider[] = [
  { provide: PROVIDER_OWNED_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readViews(p, PROVIDER_OWNED_DELEGATES) },
  {
    provide: BOOKING_INTENT_TX, inject: [PrismaService],
    useFactory: (p: PrismaService): BookingIntentTxPort => ({
      count: (tx: OwnerTx, args) => (tx ?? p).bookingIntent.count(args),
      updateMany: (tx: OwnerTx, args) => (tx ?? p).bookingIntent.updateMany(args),
    }),
  },
  { provide: PROVIDER_INDEX_WRITES, inject: [PrismaService], useFactory: (p: PrismaService): ProviderIndexWritePort => ({ updateMany: (args) => p.provider.updateMany(args) }) },
];
export const OWNER_READ_TOKENS_2 = [PROVIDER_OWNED_READS, BOOKING_INTENT_TX, PROVIDER_INDEX_WRITES];

import { PROVIDER_OWNED_ACCESS, PROVIDER_OWNED_ACCESS_OPS, buildAccess } from '@kiorly/platform/common/ports/owner-reads.port';
/** Batch 3: typed read/write/transaction access to the PROVIDER-owned tables other zones must change (lab, widget, enrolment, registry, calendar, patient link). */
export const OWNER_ACCESS_PROVIDERS: Provider[] = [{ provide: PROVIDER_OWNED_ACCESS, inject: [PrismaService], useFactory: (p: PrismaService) => buildAccess(p, PROVIDER_OWNED_ACCESS_OPS) }];
