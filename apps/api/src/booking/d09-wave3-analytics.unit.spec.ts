import { analyticsEventKey } from '@kiorly/contracts';
import { BookingService } from './booking.service';
import { CatalogService } from '../catalog/catalog.service';

function mkThis(aggregate: any) {
  return {
    prisma: {
      provider: { count: jest.fn(async () => 3), findMany: jest.fn(async () => [{ id: 'p1' }]) },
      bookingIntent: { groupBy: jest.fn(async () => [{ status: 'CONFIRMED', _count: 2 }]), count: jest.fn(async () => 1) },
      safetyAlert: { groupBy: jest.fn(async () => [{ kind: 'X', _count: 1 }]) },
    },
    catalog: { homeDistricts: jest.fn(async () => ({ maadi: true })) },
    analyticsAggregate: aggregate,
  } as any;
}

describe('D09 wave 3 — liquidity via analyticsAggregate', () => {
  it('one aggregate call answers the four counts and byCareType', async () => {
    const aggregate = { aggregate: jest.fn(async () => ({
      totals: [{ name: 'results_viewed', count: 10 }, { name: 'booking_confirmed', count: 4 }, { name: 'visit_attended', count: 3 }, { name: 'no_show', count: 1 }],
      groups: [{ name: 'results_viewed', careType: 'DOCTORS', serviceLocation: 'IN_CLINIC', count: 10 }], asOf: 'x',
    })) };
    const th = mkThis(aggregate);
    const out: any = await (BookingService.prototype as any).liquidity.call(th, 30, ['EG']);
    expect(aggregate.aggregate).toHaveBeenCalledTimes(1);
    expect(out.searches).toBe(10); expect(out.confirmedBookings).toBe(4); expect(out.attended).toBe(3); expect(out.noShow).toBe(1);
    expect(out.byCareType).toEqual([{ name: 'results_viewed', careType: 'DOCTORS', serviceLocation: 'IN_CLINIC', count: 10 }]);
    expect(out.analyticsDegraded).toBe(false);
  });

  it('a denied/failing handle yields zeros flagged degraded', async () => {
    const aggregate = { aggregate: jest.fn(async () => { const e: any = new Error('MARKETPLACE_HANDLE_UNAVAILABLE'); e.status = 503; throw e; }) };
    const out: any = await (BookingService.prototype as any).liquidity.call(mkThis(aggregate), 30);
    expect(out.searches).toBe(0); expect(out.byCareType).toEqual([]); expect(out.analyticsDegraded).toBe(true);
  });

  it('an empty markets list does not call the handle and shows zeros', async () => {
    const aggregate = { aggregate: jest.fn() };
    const out: any = await (BookingService.prototype as any).liquidity.call(mkThis(aggregate), 30, []);
    expect(aggregate.aggregate).not.toHaveBeenCalled();
    expect(out.searches).toBe(0); expect(out.byCareType).toEqual([]);
  });
});

describe('D09 wave 3 — analytics.event.recorded.v1 outbox write', () => {
  it('emits with a stable eventKey and reuses the same dedupeKey on replay', async () => {
    const enqueue = jest.fn(async () => ({}));
    const svc: any = Object.create(CatalogService.prototype);
    svc.outbox = { enqueue };
    svc.prisma = {};
    await svc.track('results_viewed', { actionId: 'abc', market: 'EG', district: 'maadi' });
    await svc.track('results_viewed', { actionId: 'abc', market: 'EG' });
    expect(enqueue).toHaveBeenCalledTimes(2);
    const e: any = (enqueue.mock.calls as any[])[0][1];
    expect(e.type).toBe('analytics.event.recorded.v1');
    expect(e.payload.eventKey).toBe(analyticsEventKey('results_viewed', 'abc'));
    expect(e.dedupeKey).toBe(e.payload.eventKey);
    expect((enqueue.mock.calls as any[])[1][1].dedupeKey).toBe(e.dedupeKey);
    expect(e.payload.action).toBe('results_viewed');
  });

  it('a missing outbox never fails the tracked action', async () => {
    const svc: any = Object.create(CatalogService.prototype);
    svc.outbox = undefined; svc.prisma = {};
    await expect(svc.track('results_viewed', {})).resolves.toBeUndefined();
  });
});
