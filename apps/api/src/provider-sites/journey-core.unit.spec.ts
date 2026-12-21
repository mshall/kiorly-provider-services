import { applyEvent, expireIfDue, newJourney, type JourneyEvent, type JourneyState } from './journey-core';

const j = (o: Partial<{ pay: boolean; exp: string | null }> = {}): JourneyState => newJourney({ journeyId: 'j1', correlationId: 'corr-1', siteId: 's1', product: 'CLINIC', paymentRequired: o.pay ?? true, reservationExpiresAt: o.exp === undefined ? '2026-12-21T10:15:00Z' : o.exp });
let n = 0;
const ev = (axis: JourneyEvent['axis'], to: string, seq: number, id = `e${++n}`, corr = 'corr-1'): JourneyEvent => ({ eventId: id, axis, to, seq, at: '2026-12-21T10:00:00Z', correlationId: corr });

describe('V6-B journey axes', () => {
  it('request received is not confirmed, pending is not paid, prepared is not handed over, completed is not released', () => {
    let s = j();
    expect([s.request, s.payment, s.fulfillment, s.release]).toEqual(['RECEIVED', 'PENDING', 'NOT_STARTED', 'NOT_RELEASED']);
    s = applyEvent(s, ev('fulfillment', 'IN_PROGRESS', 1)).state; s = applyEvent(s, ev('fulfillment', 'PREPARED', 2)).state;
    expect([s.fulfillment, s.request, s.payment]).toEqual(['PREPARED', 'RECEIVED', 'PENDING']);
    s = applyEvent(s, ev('fulfillment', 'HANDED_OVER', 3)).state; s = applyEvent(s, ev('fulfillment', 'COMPLETED', 4)).state;
    expect([s.fulfillment, s.release]).toEqual(['COMPLETED', 'NOT_RELEASED']);
    expect(applyEvent(s, ev('release', 'RELEASED', 1)).state.release).toBe('RELEASED');
  });
  it('rejects skipping states and reports it', () => {
    const r = applyEvent(j(), ev('fulfillment', 'HANDED_OVER', 1)); expect(r.outcome).toBe('ILLEGAL'); expect(r.state.fulfillment).toBe('NOT_STARTED');
    expect(applyEvent(j(), ev('payment', 'REFUNDED', 1)).outcome).toBe('ILLEGAL');
  });
  it('duplicates and replays are ignored: one payment event applies once', () => {
    let s = j(); const e = ev('payment', 'PAID', 1, 'pay-1');
    const a = applyEvent(s, e); expect(a.outcome).toBe('APPLIED'); s = a.state;
    const b = applyEvent(s, e); expect(b.outcome).toBe('DUPLICATE'); expect(b.state).toBe(s);
    const c = applyEvent(s, ev('payment', 'PAID', 1, 'pay-1-replayed-with-new-id')); expect(c.outcome).toBe('STALE'); expect(c.compensations).toEqual([]);
  });
  it('out-of-order callbacks cannot move an axis backwards', () => {
    let s = j(); s = applyEvent(s, ev('payment', 'AUTHORIZED', 2)).state; s = applyEvent(s, ev('payment', 'PAID', 3)).state;
    const late = applyEvent(s, ev('payment', 'FAILED', 1)); expect(late.outcome).toBe('STALE'); expect(late.state.payment).toBe('PAID');
  });
  it('wrong correlation id never changes state', () => { const r = applyEvent(j(), ev('request', 'CONFIRMED', 1, 'x', 'other')); expect(r.outcome).toBe('WRONG_CORRELATION'); expect(r.state.request).toBe('RECEIVED'); });
  it('late payment after expiry yields exactly one refund-required and the reservation is released once', () => {
    let s = j(); const exp = expireIfDue(s, new Date('2026-12-21T10:16:00Z'), 'exp-1', 1);
    expect(exp.state.request).toBe('EXPIRED'); expect(exp.compensations).toEqual([{ kind: 'RELEASE_RESERVATION', journeyId: 'j1', reason: 'REQUEST_TERMINAL' }]);
    s = exp.state;
    const paid = applyEvent(s, ev('payment', 'PAID', 1, 'late-pay')); expect(paid.compensations).toEqual([{ kind: 'REFUND_REQUIRED', journeyId: 'j1', reason: 'PAID_AFTER_TERMINAL_REQUEST' }]);
    const again = applyEvent(paid.state, ev('payment', 'REFUND_PENDING', 2)); expect(again.compensations).toEqual([]);
    expect(expireIfDue(paid.state, new Date('2026-12-21T11:00:00Z'), 'exp-2', 2).outcome).toBe('STALE');
  });
  it('cancel after paid requires refund; cancel after release withdraws the release; no double emission', () => {
    let s = j(); s = applyEvent(s, ev('request', 'CONFIRMED', 1)).state; s = applyEvent(s, ev('payment', 'PAID', 1)).state;
    s = applyEvent(s, ev('release', 'RELEASED', 1)).state;
    const c = applyEvent(s, ev('request', 'CANCELLED', 2));
    expect(c.compensations.map((x) => x.kind).sort()).toEqual(['REFUND_REQUIRED', 'RELEASE_RESERVATION', 'WITHDRAW_RELEASE']);
    expect(applyEvent(c.state, ev('request', 'CANCELLED', 3)).compensations).toEqual([]);
  });
  it('no payment axis movement when payment is not required', () => { expect(applyEvent(j({ pay: false }), ev('payment', 'PAID', 1)).outcome).toBe('ILLEGAL'); });
  it('does not expire a confirmed request', () => { const s = applyEvent(j(), ev('request', 'CONFIRMED', 1)).state; expect(expireIfDue(s, new Date('2026-12-22T00:00:00Z'), 'x', 2).state.request).toBe('CONFIRMED'); });
});
