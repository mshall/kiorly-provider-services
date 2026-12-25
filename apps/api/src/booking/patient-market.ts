/**
 * AH-C2 F2 (W540): resolution of the PATIENT market for the founder-decision-A guard (a booking never crosses markets). Leaf file, no Nest, no Prisma.
 *
 * Order: (1) the owner-supplied market (identity owner, passed only by the signed service port, never from an HTTP body) (2) the local patient profile market (3) unknown.
 * Unknown FAILS CLOSED unless the rollback switch PROVIDER_PATIENT_MARKET_STRICT=false is set (then the old behaviour: the guard is skipped).
 * A value that is not exactly a two-letter upper-case market code is treated as unknown, never repaired or trusted.
 */
export const PATIENT_MARKET_STRICT_VAR = 'PROVIDER_PATIENT_MARKET_STRICT';
export const PATIENT_MARKET_UNKNOWN = 'PATIENT_MARKET_UNKNOWN';

export const patientMarketStrict = (env: Record<string, string | undefined> = process.env): boolean => !['false', '0', 'off', 'no'].includes((env[PATIENT_MARKET_STRICT_VAR] ?? '').trim().toLowerCase());

export const asMarketCode = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Z]{2}$/.test(v) ? v : undefined);

export function resolvePatientMarket(ownerMarket: unknown, profileMarket: unknown): string | undefined {
  if (ownerMarket !== undefined && ownerMarket !== null) return asMarketCode(ownerMarket); // an owner value that is unusable is unknown: it never falls back to the (possibly lazily defaulted) local row
  return asMarketCode(profileMarket);
}
