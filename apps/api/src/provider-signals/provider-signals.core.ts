/**
 * Operational reliability signals of a provider (Depth Master 05): what the marketplace itself observed about booking operations. Never a medical quality score.
 * Pure rules. A figure is published only with a minimum sample, a stated period and denominator, a freshness time and an open dispute process; a sparse or disputed figure is suppressed, not guessed.
 * Punctuality and wait time are NOT computed: the marketplace has no consultation-start signal (it needs the clinic app to send one).
 */
export const MIN_SAMPLE = 20;
export const PERIOD_DAYS = 90;
export const SIGNAL_KEYS = ['confirmation_speed', 'facility_cancellations', 'slot_accuracy'] as const;
export type SignalKey = (typeof SIGNAL_KEYS)[number];

export interface SignalFacts {
  /** Bookings that reached CONFIRMED in the period, with seconds from request to confirmation. */
  confirmedSeconds: number[];
  /** Of those confirmed in the period, how many the facility later cancelled. */
  facilityCancelled: number;
  /** Booking attempts that reached the facility in the period, and how many failed because the slot was no longer there. */
  attempts: number;
  slotFailures: number;
}
export interface Signal { key: SignalKey; value: number | null; unit: 'seconds' | 'percent'; denominator: number; suppressed: boolean; reason: 'SPARSE' | 'DISPUTED' | null }
export interface SignalSet { periodDays: number; minSample: number; computedAt: string; scope: 'MARKETPLACE_OBSERVED'; signals: Signal[]; dispute: { open: boolean; how: string } }

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length ? (s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2)) : 0; };
const pct = (n: number, d: number) => Math.round((n / d) * 1000) / 10;

export function computeSignals(f: SignalFacts, o: { now: Date; disputed: boolean }): SignalSet {
  const mk = (key: SignalKey, unit: Signal['unit'], denominator: number, value: () => number): Signal => {
    if (o.disputed) return { key, value: null, unit, denominator, suppressed: true, reason: 'DISPUTED' };
    if (denominator < MIN_SAMPLE) return { key, value: null, unit, denominator, suppressed: true, reason: 'SPARSE' };
    return { key, value: value(), unit, denominator, suppressed: false, reason: null };
  };
  return {
    periodDays: PERIOD_DAYS, minSample: MIN_SAMPLE, computedAt: o.now.toISOString(), scope: 'MARKETPLACE_OBSERVED',
    signals: [
      mk('confirmation_speed', 'seconds', f.confirmedSeconds.length, () => median(f.confirmedSeconds)),
      mk('facility_cancellations', 'percent', f.confirmedSeconds.length, () => pct(f.facilityCancelled, f.confirmedSeconds.length)),
      mk('slot_accuracy', 'percent', f.attempts, () => pct(f.attempts - f.slotFailures, f.attempts)),
    ],
    dispute: { open: o.disputed, how: 'The facility can dispute these figures; while a dispute is open they are not shown.' },
  };
}
