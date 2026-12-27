import { isPayLedgerGuardError, PAY_LEDGER_NOT_OWNED_BODY } from './pay-ledger-guard-error';

describe('pay ledger guard error recognition (F1)', () => {
  it('recognises the trigger message directly, in the cause chain and in adapter meta', () => {
    expect(isPayLedgerGuardError(new Error('PAY_LEDGER_NOT_OWNED_HERE: INSERT on LedgerTx refused'))).toBe(true);
    expect(isPayLedgerGuardError(Object.assign(new Error('driver failed'), { cause: new Error('x PAY_LEDGER_NOT_OWNED_HERE y') }))).toBe(true);
    expect(isPayLedgerGuardError({ message: 'Invalid `prisma.ledgerTx.create()`', meta: { driverAdapterError: { cause: { message: 'PAY_LEDGER_NOT_OWNED_HERE' } } } })).toBe(true);
  });
  it('does not match anything else, and stops on a cyclic cause', () => {
    for (const x of [null, undefined, 'PAY_LEDGER_NOT_OWNED_HERE', new Error('unique constraint'), { message: 7 }]) expect(isPayLedgerGuardError(x)).toBe(false);
    const a: { cause?: unknown; message: string } = { message: 'a' }; a.cause = a;
    expect(isPayLedgerGuardError(a)).toBe(false);
  });
  it('the typed body carries a stable code and no database text', () => {
    expect(PAY_LEDGER_NOT_OWNED_BODY.code).toBe('PAY_LEDGER_NOT_OWNED_HERE');
    expect(PAY_LEDGER_NOT_OWNED_BODY.message).not.toMatch(/postgres|trigger|table|sql/i);
  });
});
