/**
 * Abuse control for the applicant routes (OB-14, W345). Every route is authenticated (a verified Passport account), so the limit is per signed-in
 * person and bucket, shared across API instances (Postgres limiter), on top of the edge limits. Numbers are generous for a person filling a form
 * and small for anything that costs storage, scanning or guessing: the assist-code redemption is the only guessable secret on these routes.
 */
export type ApplicantBucket = 'read' | 'write' | 'start' | 'upload' | 'redeem' | 'consultant';
const MIN = 60_000;
export const APPLICANT_LIMITS: Record<ApplicantBucket, { limit: number; windowMs: number }> = {
  read: { limit: 240, windowMs: MIN },
  write: { limit: 120, windowMs: MIN },
  start: { limit: 10, windowMs: 60 * MIN },
  upload: { limit: 30, windowMs: 10 * MIN },
  redeem: { limit: 10, windowMs: 15 * MIN },
  consultant: { limit: 30, windowMs: 10 * MIN },
};

/** The bucket of one request, from its method and path. Unknown shapes fall to the write bucket for non-GET (the stricter of the two common ones). */
export function applicantBucketFor(method: string, path: string): ApplicantBucket {
  const m = method.toUpperCase();
  if (/\/assist\/redeem\/?$/.test(path)) return 'redeem';
  if (/\/consultant(\/|$)/.test(path)) return 'consultant';
  if (m === 'POST' && /\/documents\/?$/.test(path)) return 'upload';
  if (m === 'POST' && /\/applicant\/drafts\/?$/.test(path)) return 'start';
  return m === 'GET' || m === 'HEAD' ? 'read' : 'write';
}
