/**
 * Controlled and narcotic medicines are always blocked from online ordering and are never listed (fail-safe default approved 29 Nov 2026, Egypt, KSA, UAE).
 * No setting, flag or role overrides it. This is the provider service's own copy of that rule: the shared eRx library is private and cannot be a dependency of
 * this public repository. The behaviour is pinned by controlled-medicine.unit.spec.ts so a change here is deliberate and reviewed on both sides.
 */
export interface DrugSafetyInput {
  /** Explicit flag from the drug catalogue. */
  controlled?: boolean | null;
  /** Schedule or class text from a catalogue (for example "II", "narcotic"); empty, "none", "otc" and "unscheduled" mean not scheduled. */
  schedule?: string | null;
}

const NOT_SCHEDULED = new Set(['', 'none', 'n/a', 'na', 'otc', 'unscheduled', 'not controlled', 'non-controlled', 'uncontrolled', 'false', '0']);

/** Blocked when the flag is true or a schedule text says anything other than "not scheduled". An item that states neither is NOT blocked here (callers decide), and nothing overrides a block. */
export function isControlled(d: DrugSafetyInput): boolean {
  if (d.controlled === true) return true;
  const sched = typeof d.schedule === 'string' ? d.schedule.trim().toLowerCase() : '';
  return sched !== '' && !NOT_SCHEDULED.has(sched);
}

/** Items of a list that must stop an order. */
export function controlledBlockers<T extends DrugSafetyInput>(items: readonly T[]): T[] {
  return items.filter((i) => isControlled(i));
}
