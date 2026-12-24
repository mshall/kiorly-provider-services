import { DIRECT_ERROR_CODES, directErrorKind, KiorlyClient, KiorlyHttpError, KiorlyTransientError } from '@kiorly/platform/kiorly-link/kiorly-public';

/** W172: the pinned @kiorly/platform carries the direct channel consumer (KiorlyClient.direct*, directErrorKind); a pin that drops it fails here. */
describe('pinned @kiorly/platform direct channel consumer', () => {
  it('exports the seven direct* calls', () => {
    const c = new KiorlyClient() as unknown as Record<string, unknown>;
    for (const m of ['directSlots', 'directCreateHold', 'directReleaseHold', 'directConfirmBooking', 'directGetBooking', 'directCancelBooking', 'directRescheduleBooking']) expect(typeof c[m]).toBe('function');
  });
  it('classifies the documented outcomes', () => {
    expect(directErrorKind(new KiorlyHttpError(409, 'SLOT_TAKEN', { alternatives: [] }))).toMatchObject({ kind: 'DEFINITIVE', code: 'SLOT_TAKEN' });
    expect(directErrorKind(new KiorlyTransientError('HTTP 503', 'HTTP_5XX', 503, 'CLINIC_PAUSED', 60))).toEqual({ kind: 'RETRY_LATER', code: 'CLINIC_PAUSED', retryAfterSeconds: 60 });
    expect(directErrorKind(new KiorlyTransientError('timeout', 'TIMEOUT'))).toEqual({ kind: 'RETRY_SAME_KEY', reason: 'TIMEOUT' });
    expect(DIRECT_ERROR_CODES.CLINIC_PAUSED.status).toBe(503);
  });
});
