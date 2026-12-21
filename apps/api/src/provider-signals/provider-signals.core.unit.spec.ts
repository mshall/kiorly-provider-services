import { computeSignals, MIN_SAMPLE } from './provider-signals.core';

const now = new Date('2027-01-01T00:00:00Z');
const many = (n: number, s = 600) => Array.from({ length: n }, () => s);

describe('provider signals (publication rules)', () => {
  it('sparse data is suppressed, never guessed', () => {
    const r = computeSignals({ confirmedSeconds: many(MIN_SAMPLE - 1), facilityCancelled: 2, attempts: 5, slotFailures: 1 }, { now, disputed: false });
    expect(r.signals.every((s) => s.suppressed && s.value === null && s.reason === 'SPARSE')).toBe(true);
  });
  it('a sufficient sample publishes with its denominator, period and freshness', () => {
    const r = computeSignals({ confirmedSeconds: [...many(10, 300), ...many(10, 900)], facilityCancelled: 2, attempts: 40, slotFailures: 4 }, { now, disputed: false });
    expect(r).toMatchObject({ periodDays: 90, minSample: 20, computedAt: now.toISOString(), scope: 'MARKETPLACE_OBSERVED' });
    expect(r.signals.find((s) => s.key === 'confirmation_speed')).toMatchObject({ value: 600, unit: 'seconds', denominator: 20, suppressed: false });
    expect(r.signals.find((s) => s.key === 'facility_cancellations')).toMatchObject({ value: 10, unit: 'percent', denominator: 20 });
    expect(r.signals.find((s) => s.key === 'slot_accuracy')).toMatchObject({ value: 90, denominator: 40 });
  });
  it('an open dispute hides every figure', () => {
    const r = computeSignals({ confirmedSeconds: many(50), facilityCancelled: 0, attempts: 50, slotFailures: 0 }, { now, disputed: true });
    expect(r.signals.every((s) => s.suppressed && s.reason === 'DISPUTED')).toBe(true);
    expect(r.dispute.open).toBe(true);
  });
  it('there is no punctuality, wait time or quality score key', () => {
    const keys = computeSignals({ confirmedSeconds: [], facilityCancelled: 0, attempts: 0, slotFailures: 0 }, { now, disputed: false }).signals.map((s) => s.key);
    expect(keys).toEqual(['confirmation_speed', 'facility_cancellations', 'slot_accuracy']);
  });
});
