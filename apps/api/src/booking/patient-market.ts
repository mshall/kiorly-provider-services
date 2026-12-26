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

/**
 * W573: the identity OWNER's answer for a patient the provider has no market for (no signed-port value, no local profile row). On a split deployment the HTTP route cannot receive the market
 * (never from a body), and a brand-new patient has no provider-side profile row. The provider asks the owner over the existing signed read `patient-identity.resolveSubject` (callee SHARED,
 * read, no idempotency key, no state written here) and uses the `market` the owner states. Same guard as before: only an exact two-letter upper-case code counts; the owner stating nothing,
 * an unknown subject, an older owner without the field, or a non-transport refusal is UNKNOWN (fail closed, 403 PATIENT_MARKET_UNKNOWN). A transport failure (peer down, timeout, open circuit)
 * is NOT turned into "unknown": it propagates as the typed retryable 503 so the patient can retry. Rollback of just this lookup: PROVIDER_PATIENT_MARKET_OWNER_READ=false.
 */
export const PATIENT_MARKET_OWNER_READ_VAR = 'PROVIDER_PATIENT_MARKET_OWNER_READ';
export const patientMarketOwnerReadOn = (env: Record<string, string | undefined> = process.env): boolean => !['false', '0', 'off', 'no'].includes((env[PATIENT_MARKET_OWNER_READ_VAR] ?? '').trim().toLowerCase());

export interface PatientIdentityReader { resolveSubject(input: { sub: string }): Promise<unknown> }
/** Duck-typed so this leaf file stays free of platform imports: a transport failure is a PortError whose status is 5xx and that is not a domain answer. */
const isTransportFailure = (e: unknown): boolean => {
  const x = e as { status?: unknown; code?: unknown; domain?: unknown } | null;
  return !!x && typeof x.status === 'number' && x.status >= 500 && x.domain !== true && x.code !== 'PORT_OP_NOT_WIRED';
};

export async function ownerPatientMarket(reader: PatientIdentityReader | undefined, sub: string): Promise<string | undefined> {
  if (!reader) return undefined;
  let r: unknown;
  try { r = await reader.resolveSubject({ sub }); } catch (e) { if (isTransportFailure(e)) throw e; return undefined; }
  const o = r as { exists?: unknown; sub?: unknown; market?: unknown } | null;
  if (!o || o.exists !== true || (o.sub !== undefined && o.sub !== sub)) return undefined; // the answer must be about THIS subject
  return asMarketCode(o.market);
}
