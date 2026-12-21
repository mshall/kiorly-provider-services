import { DENTAL_CATEGORY, DENTAL_LABELS, DENTAL_MARKETPLACE_FLAG, inDentalCategory, isDentalCategory } from './dental-category';
import { FLAG_CATALOGUE } from '@kiorly/platform/control-plane/flag-catalogue';

describe('dental category rule (KDE, ADR-095)', () => {
  it('is a view over existing listings: a LIVE dentistry listing is in it, everything else is not', () => {
    expect(inDentalCategory({ specialty: 'dentistry', status: 'LIVE' })).toBe(true);
    expect(inDentalCategory({ specialty: 'dentistry', status: 'PAUSED' })).toBe(false);
    expect(inDentalCategory({ specialty: 'dermatology', status: 'LIVE' })).toBe(false);
    expect(inDentalCategory({ specialty: null })).toBe(false);
  });
  it('recognises the category param case-insensitively and nothing else', () => {
    expect(isDentalCategory('dental')).toBe(true);
    expect(isDentalCategory(' DENTAL ')).toBe(true);
    expect(isDentalCategory('DOCTORS')).toBe(false);
    expect(isDentalCategory(undefined)).toBe(false);
  });
  it('has EN and AR labels', () => { expect(DENTAL_CATEGORY).toBe('DENTAL'); expect(DENTAL_LABELS.ar).toBe('الأسنان'); expect(DENTAL_LABELS.en).toBe('Dental'); });
  it('the flag is launch-locked (default OFF) in our catalogue', () => {
    expect(FLAG_CATALOGUE.find((f) => f.key === DENTAL_MARKETPLACE_FLAG)).toMatchObject({ product: 'kiorly-dental', class: 'LAUNCH_LOCKED', launchLocked: true });
  });
});
