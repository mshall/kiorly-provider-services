/**
 * G01 S12-R024/R021: the one decision of the organisation listing gate (`clinic.kiorly_listing`) for a surface that serves a listing to a patient.
 * Shown when the flag is effectively ON, or when it is only off because its dependency is off (the same rule as search). Nothing else shows a listing.
 */
export const listingShown = (d: { effective: boolean; reason?: string | null }): boolean => d.effective || d.reason === 'DEPENDENCY_OFF';
