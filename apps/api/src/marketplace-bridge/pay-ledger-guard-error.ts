/**
 * AH-C2 F1 (W540): the database row trigger of migration 20271225900001 raises `PAY_LEDGER_NOT_OWNED_HERE` when money state is written on a Provider database that does not own the Pay ledger.
 * Leaf file (no Nest, no Prisma): recognises that error however the driver adapter wraps it (message, cause chain, adapter fields) without ever echoing the database text to a caller.
 */
export const PAY_LEDGER_NOT_OWNED_CODE = 'PAY_LEDGER_NOT_OWNED_HERE';

export function isPayLedgerGuardError(ex: unknown, depth = 0): boolean {
  if (!ex || typeof ex !== 'object' || depth > 5) return false;
  const e = ex as { message?: unknown; cause?: unknown; meta?: unknown; originalMessage?: unknown };
  for (const m of [e.message, e.originalMessage]) if (typeof m === 'string' && m.includes(PAY_LEDGER_NOT_OWNED_CODE)) return true;
  if (e.meta && typeof e.meta === 'object' && JSON.stringify(e.meta).includes(PAY_LEDGER_NOT_OWNED_CODE)) return true;
  return isPayLedgerGuardError(e.cause, depth + 1);
}

/** The typed answer: 503, stable code, a static message (no SQL, table or database name). */
export const PAY_LEDGER_NOT_OWNED_BODY = { code: PAY_LEDGER_NOT_OWNED_CODE, message: 'Payments are not available on this service until the Pay ledger owner is routed' } as const;
