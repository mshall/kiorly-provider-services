import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import type { PrismaService, Tx } from '@kiorly/platform/prisma/prisma.service';

export const REVIEW_INVITE_EVENT = 'ReviewInviteRequested';

/**
 * The review invitation has ONE writer: the marketplace trust service (DEFECT-13). This service no longer schedules the in-app message itself (two services, two Message tables, one
 * patient would get two invitations). On COMPLETED it writes a durable outbox row, deduped per booking with the same key the invitation itself carries (REVIEW_INVITATION:<bookingId>),
 * and the relay hands it to the trust handle, which is keyed per booking too. An unreachable marketplace fails the delivery, so the outbox retries with backoff (dead after 8 attempts,
 * visible to ops) instead of losing the invitation.
 */
@Injectable()
export class ReviewInviteService implements OnModuleInit {
  private readonly log = new Logger('ReviewInvite');
  constructor(private readonly outbox: OutboxService, @Optional() @Inject(SVC.trust) private readonly trust?: ServiceHandles['trust']) {}

  onModuleInit() { this.outbox.register(REVIEW_INVITE_EVENT, (e) => this.deliver(e.payload)); }

  /** Replaying the same booking writes nothing new. Pass the transaction of the state change to make the row atomic with it. */
  request(client: Tx | PrismaService, booking: { id: string }, params: Record<string, unknown> = {}, occurredAt = new Date()) {
    // `params` carries what the invitation text used in the monolith (the doctor display name, the visit time), so the marketplace writer renders the same text.
    return this.outbox.enqueue(client, { type: REVIEW_INVITE_EVENT, aggregateType: 'BookingIntent', aggregateId: booking.id, payload: { externalReference: booking.id, occurredAt: occurredAt.toISOString(), params }, dedupeKey: `REVIEW_INVITATION:${booking.id}` });
  }

  async deliver(p: { externalReference: string; occurredAt?: string; params?: Record<string, unknown> }): Promise<void> {
    if (!this.trust) throw new Error('trust handle unavailable'); // retried by the outbox
    const r = await this.trust.onInvitationEligible({ externalReference: p.externalReference, occurredAt: p.occurredAt, params: p.params });
    if (r === 'UNKNOWN_BOOKING') throw new Error('UNKNOWN_BOOKING'); // the marketplace cannot see the booking yet: retry, never drop
    this.log.debug(`invitation ${p.externalReference}: ${String(r)}`);
  }
}
