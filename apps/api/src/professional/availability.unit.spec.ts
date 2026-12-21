import { freeBusy, withinHours, zonedInstant, type Hours } from './availability';

const at = (s: string) => new Date(s);
const CAIRO: Hours = { weekday: 1, startMinute: 9 * 60, endMinute: 17 * 60, timezone: 'Africa/Cairo' };

describe('practitioner free/busy', () => {
  it('converts wall-clock hours with the zone rules of that date, summer and winter', () => {
    expect(new Date(zonedInstant(2027, 3, 1, 9 * 60, 'Africa/Cairo')).toISOString()).toBe('2027-03-01T07:00:00.000Z');
    expect(new Date(zonedInstant(2027, 7, 5, 9 * 60, 'Africa/Cairo')).toISOString()).toBe('2027-07-05T06:00:00.000Z');
    expect(new Date(zonedInstant(2027, 3, 1, 9 * 60, 'Asia/Riyadh')).toISOString()).toBe('2027-03-01T06:00:00.000Z');
  });

  it('reports available, held, busy and outside hours, with nothing but a window and a status', () => {
    const out = freeBusy({ from: at('2027-03-01T06:00:00Z'), to: at('2027-03-01T16:00:00Z') },
      [{ from: at('2027-03-01T08:00:00Z'), to: at('2027-03-01T09:00:00Z'), held: false }, { from: at('2027-03-01T10:00:00Z'), to: at('2027-03-01T11:00:00Z'), held: true }], [CAIRO], false);
    expect(out.map((s) => [s.from.toISOString().slice(11, 16), s.status])).toEqual([
      ['06:00', 'UNAVAILABLE'], ['07:00', 'AVAILABLE'], ['08:00', 'BUSY'], ['09:00', 'AVAILABLE'], ['10:00', 'TENTATIVELY_HELD'], ['11:00', 'AVAILABLE'], ['15:00', 'UNAVAILABLE'],
    ]);
    expect(Object.keys(out[0]!).sort()).toEqual(['from', 'status', 'to']);
  });

  it('never asserts availability without working hours or with a silent source', () => {
    const range = { from: at('2027-03-01T08:00:00Z'), to: at('2027-03-01T09:00:00Z') };
    expect(freeBusy(range, [], [], false)[0]!.status).toBe('UNKNOWN');
    expect(freeBusy(range, [], [CAIRO], true)[0]!.status).toBe('UNKNOWN');
  });

  it('checks a window fits inside working hours', () => {
    expect(withinHours([CAIRO], { from: at('2027-03-01T07:00:00Z'), to: at('2027-03-01T08:00:00Z') })).toBe(true);
    expect(withinHours([CAIRO], { from: at('2027-03-01T14:30:00Z'), to: at('2027-03-01T15:30:00Z') })).toBe(false);
  });
});
