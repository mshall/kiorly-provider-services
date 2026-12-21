import { controlledBlockers, isControlled } from './controlled-medicine';

describe('controlled medicine rule (fail-safe, no override)', () => {
  it('blocks an explicit controlled flag whatever the schedule says', () => {
    expect(isControlled({ controlled: true })).toBe(true);
    expect(isControlled({ controlled: true, schedule: 'otc' })).toBe(true);
  });
  it('blocks any schedule or class text that is not a "not scheduled" word', () => {
    for (const s of ['II', 'narcotic', 'psychotropic', 'Schedule 4', ' CONTROLLED ']) expect(isControlled({ schedule: s })).toBe(true);
  });
  it('does not block items that are explicitly or implicitly not scheduled', () => {
    for (const s of ['', 'none', 'N/A', 'OTC', 'Unscheduled', 'not controlled', 'false', '0', null, undefined]) expect(isControlled({ schedule: s })).toBe(false);
    expect(isControlled({ controlled: false })).toBe(false);
    expect(isControlled({})).toBe(false);
  });
  it('filters a list down to the blockers', () => {
    const items = [{ sku: 'a' }, { sku: 'b', controlled: true }, { sku: 'c', schedule: 'II' }, { sku: 'd', schedule: 'otc' }];
    expect(controlledBlockers(items).map((i) => i.sku)).toEqual(['b', 'c']);
  });
});

/** Parity with the shared eRx rule: the fixture holds only input/expected-output pairs recorded from that rule's behaviour (no rule text). Regenerate it from the eRx library when that rule changes. */
import parity from './controlled-medicine.parity.fixture.json';
describe('parity with the shared eRx controlled-medicine rule', () => {
  it.each(parity as Array<{ input: { controlled?: boolean | null; schedule?: string | null }; blocked: boolean }>)('$input => $blocked', ({ input, blocked }) => {
    expect(isControlled(input)).toBe(blocked);
  });
});
