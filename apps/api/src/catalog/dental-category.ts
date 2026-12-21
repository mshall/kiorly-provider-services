/**
 * Dental service category (KDE, ADR-095). It is a VIEW over the existing practitioner listings, never a second listing:
 * a dentist already listed through Clinic (specialty dentistry) keeps exactly one Provider row, and the Dental category
 * filters that same row. Nothing is created, copied or duplicated, so a dentist appears once in general search and once in Dental.
 *
 * The category exists only while `dental.marketplace` is ON (default OFF: launch-locked, pilot). When OFF it is absent from
 * GET /care-types and a request for it is 403 FEATURE_DISABLED, so patients see no tile and no route.
 */
// TODO(contracts 1.20.0): replace with the FLAG_KEYS constant from @kiorly/contracts once 1.20.0 is vendored (vendor/ still holds 1.18.0).
export const DENTAL_MARKETPLACE_FLAG = 'dental.marketplace';
export const DENTAL_CATEGORY = 'DENTAL';
export const DENTAL_SPECIALTY = 'dentistry';
export const DENTAL_LABELS = { en: 'Dental', ar: 'الأسنان' } as const;

export const isDentalCategory = (careType: string | undefined | null): boolean => String(careType ?? '').trim().toUpperCase() === DENTAL_CATEGORY;

/** A listing belongs to the Dental category iff it is a LIVE doctor-type listing whose specialty is dentistry. Pure rule used by the SQL filter and by the tests. */
export const inDentalCategory = (p: { specialty: string | null; status?: string }): boolean => (p.status ?? 'LIVE') === 'LIVE' && p.specialty === DENTAL_SPECIALTY;
