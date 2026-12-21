/**
 * V7 section 09: durable state of a subdomain NAME (slug), derived from registry facts so it can never drift from them.
 * AVAILABLE -> RESERVED -> ACTIVE -> REDIRECTING -> QUARANTINED -> AVAILABLE, with REVIEW_REQUIRED beside RESERVED. The website keeps its stable `siteId`
 * through every rename; only the name moves. Transitions are audited by the callers in `ProviderDomainAudit`.
 */
export const SLUG_STATES = ['AVAILABLE', 'RESERVED', 'ACTIVE', 'REDIRECTING', 'QUARANTINED', 'REVIEW_REQUIRED'] as const;
export type SlugState = (typeof SLUG_STATES)[number];
export type SlugEvent = 'RESERVE' | 'RESERVATION_ENDED' | 'ACTIVATE' | 'RENAME_AWAY' | 'REDIRECT_ENDED' | 'QUARANTINE_ENDED' | 'RELEASE' | 'FLAG_FOR_REVIEW' | 'REVIEW_APPROVED' | 'REVIEW_REJECTED' | 'RETAKE_BY_PREVIOUS_HOLDER';

export const SLUG_TRANSITIONS: Record<SlugEvent, { from: readonly SlugState[]; to: SlugState }> = {
  RESERVE: { from: ['AVAILABLE'], to: 'RESERVED' },
  RESERVATION_ENDED: { from: ['RESERVED'], to: 'AVAILABLE' },
  ACTIVATE: { from: ['RESERVED', 'AVAILABLE'], to: 'ACTIVE' },
  RENAME_AWAY: { from: ['ACTIVE'], to: 'REDIRECTING' },
  REDIRECT_ENDED: { from: ['REDIRECTING'], to: 'QUARANTINED' },
  QUARANTINE_ENDED: { from: ['QUARANTINED'], to: 'AVAILABLE' },
  /** The owner gives the name up (site removed): skips the redirect, goes straight to quarantine. */
  RELEASE: { from: ['ACTIVE', 'REDIRECTING'], to: 'QUARANTINED' },
  FLAG_FOR_REVIEW: { from: ['AVAILABLE', 'RESERVED'], to: 'REVIEW_REQUIRED' },
  REVIEW_APPROVED: { from: ['REVIEW_REQUIRED'], to: 'RESERVED' },
  REVIEW_REJECTED: { from: ['REVIEW_REQUIRED'], to: 'AVAILABLE' },
  /** Only the site that held the name before may take it back during quarantine. */
  RETAKE_BY_PREVIOUS_HOLDER: { from: ['REDIRECTING', 'QUARANTINED'], to: 'ACTIVE' },
};
export function slugTransition(from: SlugState, ev: SlugEvent): { ok: true; to: SlugState } | { ok: false } {
  const t = SLUG_TRANSITIONS[ev];
  return t.from.includes(from) ? { ok: true, to: t.to } : { ok: false };
}

export interface SlugFacts {
  /** A site currently has this slug as its primary included host. */
  activeSiteId: string | null;
  /** A live (not expired, not ended) reservation holds it. */
  reservedForSiteId: string | null;
  /** Quarantine row and whether its redirect window is still open. */
  quarantine: { siteId: string; until: string; redirectUntil: string | null } | null;
  /** Pending platform review for this name. */
  reviewPending: boolean;
}
export function deriveSlugState(f: SlugFacts, now: Date): { state: SlugState; holderSiteId: string | null } {
  const t = now.getTime();
  if (f.activeSiteId) return { state: 'ACTIVE', holderSiteId: f.activeSiteId };
  if (f.quarantine && Date.parse(f.quarantine.until) > t) {
    const redirecting = !f.quarantine.redirectUntil || Date.parse(f.quarantine.redirectUntil) > t;
    return { state: redirecting ? 'REDIRECTING' : 'QUARANTINED', holderSiteId: f.quarantine.siteId };
  }
  if (f.reviewPending) return { state: 'REVIEW_REQUIRED', holderSiteId: null };
  if (f.reservedForSiteId) return { state: 'RESERVED', holderSiteId: f.reservedForSiteId };
  return { state: 'AVAILABLE', holderSiteId: null };
}
