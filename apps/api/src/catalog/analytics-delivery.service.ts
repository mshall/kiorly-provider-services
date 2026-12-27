import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ANALYTICS_EVENT_TYPE, validateEvent } from '@kiorly/contracts';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';

/**
 * Delivery of `analytics.event.recorded.v1` (contract `analytics.event.v1`, write half; W418). `CatalogService.track` writes one outbox row per tracked action (keyed by `eventKey`); this relay
 * handler hands each row to the marketplace recorder (`SVC.analyticsRecorder`) over the existing signed service-handle port. The marketplace stores one row per `eventKey`, so a retry, a replay
 * of a DEAD row or two relays delivering the same row converge on one count. Failure behaviour is the outbox's own: any throw (marketplace unreachable, typed 503, a payload the contract refuses)
 * keeps the row FAILED and retries with backoff, DEAD after 8 attempts, visible to ops and replayable. Nothing is dropped silently and nothing is sent that the contract does not allow.
 * Messages to people never travel here: this is a data event of counts and ids only (the single communication layer is untouched).
 */
export class AnalyticsEventRefused extends Error {
  constructor(reason: string) { super(`analytics event refused before delivery: ${reason}`); this.name = 'AnalyticsEventRefused'; }
}

@Injectable()
export class AnalyticsDeliveryService implements OnModuleInit {
  private readonly log = new Logger('AnalyticsDelivery');
  constructor(private readonly outbox: OutboxService, @Optional() @Inject(SVC.analyticsRecorder) private readonly recorder?: ServiceHandles['analyticsRecorder']) {}

  onModuleInit() { this.outbox.register(ANALYTICS_EVENT_TYPE, (e) => this.deliver(e.payload)); }

  async deliver(payload: unknown): Promise<void> {
    const data = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
    // The payload must satisfy the contract schema (closed key set, closed action list, bounded tokens) before it leaves this service; the reason never repeats a value.
    const v = validateEvent(ANALYTICS_EVENT_TYPE, { eventId: `analytics_${String(data.eventKey ?? 'none')}`.slice(0, 120), type: ANALYTICS_EVENT_TYPE, aggregateType: 'AnalyticsEvent', aggregateId: String(data.eventKey ?? 'none'), occurredAt: String(data.occurredAt ?? ''), data });
    if (!v.valid) throw new AnalyticsEventRefused('the payload does not satisfy the contract');
    if (!this.recorder) throw new Error('analyticsRecorder handle unavailable'); // retried by the outbox
    const answer = await this.recorder.record(data as never);
    this.log.debug(`analytics event ${answer?.outcome ?? 'ACKED'}`);
  }
}
