import { IONISING, MODALITIES, SELF_BOOKING_ALLOWED, effectiveVerification, listableModalities, marketplaceDecision, referralRefusal, referralRoot, selfBookingAllowed } from './imaging-core';
import { FLAG_CATALOGUE } from '@kiorly/platform/control-plane/flag-catalogue';
import { MockImagingAdapter } from './imaging-mock.adapter';
import { ImagingPortError } from './imaging.port';

const on = { organization: true, branch: true, department: true, service: true };
const day = 86400_000;
const NOW = new Date('2027-01-01T00:00:00Z');
const future = new Date(NOW.getTime() + 100 * day); const past = new Date(NOW.getTime() - day);

describe('marketplaceDecision: most restrictive level wins (mirrors the vertical framework)', () => {
  it('accepts new intake only when the flag and all four levels are on', () => {
    expect(marketplaceDecision({ flagOn: true, switches: on })).toMatchObject({ acceptNew: true, reasons: [] });
  });
  it.each([['organization', 'ORGANIZATION_SWITCH_OFF'], ['branch', 'BRANCH_SWITCH_OFF'], ['department', 'DEPARTMENT_SWITCH_OFF'], ['service', 'SERVICE_SWITCH_OFF']] as const)('one %s level OFF blocks', (level, reason) => {
    expect(marketplaceDecision({ flagOn: true, switches: { ...on, [level]: false } })).toMatchObject({ acceptNew: false, reasons: [reason] });
  });
  it('reports every restrictive level, and the flag OFF blocks even when every switch is on', () => {
    expect(marketplaceDecision({ flagOn: true, switches: { ...on, organization: false, service: false } }).reasons).toEqual(['ORGANIZATION_SWITCH_OFF', 'SERVICE_SWITCH_OFF']);
    expect(marketplaceDecision({ flagOn: false, switches: on }).reasons).toEqual(['MARKETPLACE_FLAG_OFF']);
  });
  it('an unreachable centre pauses intake as a runtime reason only, and never masks a configuration reason', () => {
    expect(marketplaceDecision({ flagOn: true, switches: on, reachable: false }).reasons).toEqual(['CENTRE_UNREACHABLE']);
    expect(marketplaceDecision({ flagOn: true, switches: { ...on, branch: false }, reachable: false }).reasons).toEqual(['BRANCH_SWITCH_OFF']);
  });
  it('the in-flight policy is fixed: nothing in progress is cancelled by a switch', () => {
    expect(marketplaceDecision({ flagOn: false, switches: { ...on, organization: false } }).inFlight).toEqual({ keepExistingAppointments: true, keepUnsettledTransactions: true, keepAuditRecords: true, keepClinicalObligations: true, notifyAffectedPatients: true });
  });
});

describe('self-booking (FD-R03): blocked for every modality', () => {
  it('is false for each of the 14 modalities and the table is frozen', () => {
    expect(MODALITIES).toHaveLength(14);
    for (const m of MODALITIES) { expect(selfBookingAllowed(m)).toBe(false); expect(SELF_BOOKING_ALLOWED[m]).toBe(false); }
    expect(selfBookingAllowed('NOT_A_MODALITY')).toBe(false);
    expect(Object.isFrozen(SELF_BOOKING_ALLOWED)).toBe(true);
  });
});

describe('provider verification rules', () => {
  const base = { verification: 'VERIFIED', licenceNo: 'MOCK-1', licenceValidUntil: future, radiationLicenceNo: 'MOCK-R', radiationLicenceValidUntil: future, modalities: ['XR', 'US', 'MR'] };
  it('VERIFIED lists every declared modality when licences are in date', () => { expect(listableModalities(base, NOW)).toEqual(['XR', 'US', 'MR']); });
  it('an expired facility licence makes a VERIFIED centre EXPIRED and unlisted without anyone editing the row', () => {
    expect(effectiveVerification({ ...base, licenceValidUntil: past }, NOW)).toBe('EXPIRED');
    expect(listableModalities({ ...base, licenceValidUntil: past }, NOW)).toEqual([]);
  });
  it('NOT_VERIFIED, SUSPENDED and REVOKED never list; a VERIFIED row with no licence date is EXPIRED (fail closed)', () => {
    for (const v of ['NOT_VERIFIED', 'SUSPENDED', 'REVOKED']) expect(listableModalities({ ...base, verification: v }, NOW)).toEqual([]);
    expect(effectiveVerification({ verification: 'VERIFIED', licenceValidUntil: null }, NOW)).toBe('EXPIRED');
    expect(effectiveVerification({ verification: 'whatever', licenceValidUntil: future }, NOW)).toBe('NOT_VERIFIED');
  });
  it('ionising modalities need a valid radiation licence; ultrasound and MR do not', () => {
    for (const f of [{ ...base, radiationLicenceNo: null }, { ...base, radiationLicenceValidUntil: past }, { ...base, radiationLicenceValidUntil: null }]) expect(listableModalities(f, NOW)).toEqual(['US', 'MR']);
    expect(IONISING.has('XR')).toBe(true); expect(IONISING.has('US')).toBe(false); expect(IONISING.has('MR')).toBe(false);
  });
  it('unknown modality codes and duplicates are dropped', () => { expect(listableModalities({ ...base, modalities: ['US', 'US', 'LASER'] }, NOW)).toEqual(['US']); });
});

describe('referral gate (fail closed)', () => {
  const ok = { status: 'ISSUED', modality: 'CT', sub: 'sub_a', validUntil: future, bookingId: null };
  const t = (referral: any, referralId: string | undefined = 'ref_1', sub = 'sub_a', modality = 'CT') => referralRefusal({ modality, sub, referralId, referral }, NOW);
  it('no referral id: REFERRAL_REQUIRED for every modality', () => { for (const m of MODALITIES) expect(referralRefusal({ modality: m, sub: 'sub_a', referral: null }, NOW)).toBe('REFERRAL_REQUIRED'); });
  it('accepts an issued, unexpired, unbooked referral of the same modality for the same patient', () => { expect(t(ok)).toBeNull(); });
  it('refuses missing, foreign, cancelled, superseded, expired, wrong-modality and already-booked referrals', () => {
    expect(t(null)).toBe('REFERRAL_NOT_FOUND');
    expect(t({ ...ok, sub: 'sub_b' })).toBe('REFERRAL_NOT_FOUND'); // someone else's looks like a missing one
    expect(t({ ...ok, status: 'CANCELLED' })).toBe('REFERRAL_NOT_ISSUED');
    expect(t({ ...ok, status: 'SUPERSEDED' })).toBe('REFERRAL_NOT_ISSUED');
    expect(t({ ...ok, validUntil: past })).toBe('REFERRAL_EXPIRED');
    expect(t(ok, 'ref_1', 'sub_a', 'MR')).toBe('REFERRAL_MODALITY_MISMATCH');
    expect(t({ ...ok, bookingId: 'kx_ib_1' })).toBe('REFERRAL_ALREADY_BOOKED');
  });
  it('referral ids carry :vN after version 1', () => { expect(referralRoot('rr_1:v3')).toBe('rr_1'); expect(referralRoot('rr_1')).toBe('rr_1'); });
});

describe('the launch-locked flag', () => {
  it('kiorly.radiology_bookings is LAUNCH_LOCKED and depends on the marketplace', () => {
    expect(FLAG_CATALOGUE.find((f) => f.key === 'kiorly.radiology_bookings')).toMatchObject({ product: 'kiorly', class: 'LAUNCH_LOCKED', launchLocked: true, dependsOn: ['kiorly.marketplace'] });
  });
});

describe('mock radiology adapter (synthetic, in memory)', () => {
  const req = (o: object = {}) => ({ sourceRef: 'b1', facilityId: 'mock-rad-1', serviceId: 'mock-svc-ct', slotStartsAt: '2027-02-01T09:00:00.000Z', patient: { externalId: 'sub_a' }, referral: { referralId: 'r1', version: 1, digestSha256: 'a'.repeat(64) }, ...o });
  it('book is idempotent on sourceRef and refuses a missing referral or an OFF switch', async () => {
    const a = new MockImagingAdapter();
    const one = await a.book(req()); const two = await a.book(req());
    expect(one.created).toBe(true); expect(two).toMatchObject({ created: false, bookingRef: one.bookingRef }); expect(a.state.sent).toBe(1);
    await expect(a.book(req({ sourceRef: 'b2', referral: undefined }))).rejects.toMatchObject({ code: 'REFERRAL_REQUIRED' });
    a.state.services.find((s) => s.serviceId === 'mock-svc-ct')!.switches.branch = false;
    await expect(a.book(req({ sourceRef: 'b3' }))).rejects.toMatchObject({ code: 'MARKETPLACE_SWITCH_OFF' });
  });
  it('an outage is a transient ImagingPortError', async () => {
    const a = new MockImagingAdapter(); a.state.outage = true;
    await expect(a.facilities()).rejects.toBeInstanceOf(ImagingPortError);
    await expect(a.facilities()).rejects.toMatchObject({ transient: true });
  });
  it('uses synthetic names only', async () => { for (const f of await new MockImagingAdapter().facilities()) { expect(f.name.startsWith('Mock ')).toBe(true); expect(f.licenceNo).toMatch(/^MOCK-/); } });
});
