import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SiteModel } from './site-model';

/**
 * V6-B revisions, roles and preview tokens. Pure, no I/O.
 * A revision is an immutable-once-published snapshot of a SiteModel. At most one OPEN revision (DRAFT, IN_REVIEW, APPROVED) exists per site.
 * Rollback never edits history: it creates a new revision that copies an older model and goes through the same publish checks. It changes presentation only.
 */
/** SCHEDULED is reserved for lane N (scheduled publish): no v1 code moves a revision into it. */
export const REVISION_STATES = ['DRAFT', 'IN_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED', 'SUPERSEDED', 'WITHDRAWN', 'REJECTED', 'DISCARDED'] as const;
export type RevisionState = (typeof REVISION_STATES)[number];
export const OPEN_STATES: readonly RevisionState[] = ['DRAFT', 'IN_REVIEW', 'APPROVED'];
/** States whose content is immutable: a publication snapshot can never be edited, only superseded or withdrawn. */
export const IMMUTABLE_STATES: readonly RevisionState[] = ['SCHEDULED', 'PUBLISHED', 'SUPERSEDED', 'WITHDRAWN', 'REJECTED', 'DISCARDED'];
export type RevisionKind = 'EDIT' | 'ROLLBACK';

export interface RevisionRecord {
  revisionId: string;
  siteId: string;
  /** Per-site serial, assigned atomically by the store. */
  number: number;
  state: RevisionState;
  kind: RevisionKind;
  rollbackOfNumber: number | null;
  /** Number of the revision that was live when this draft was opened; used to flag a stale base. */
  baseNumber: number | null;
  schemaVersion: number;
  model: SiteModel;
  contentHash: string;
  authorSub: string;
  reviewerSub: string | null;
  approvedHash: string | null;
  publisherSub: string | null;
  /** Client-supplied idempotency key of the publish that made this revision live. Unique per site. */
  publishKey: string | null;
  note: string | null;
  /** Optimistic token: every write requires the version it read. */
  version: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}
export interface LivePointer {
  siteId: string;
  revisionId: string;
  revisionNumber: number;
  /** The registry publicationVersion that was applied for this revision, or null while the registry step is still pending (see service.reconcile). */
  appliedPublicationVersion: number | null;
  publishedAt: string;
  version: number;
}

const TRANSITIONS: Record<RevisionState, readonly RevisionState[]> = {
  DRAFT: ['IN_REVIEW', 'APPROVED', 'PUBLISHED', 'DISCARDED'],
  IN_REVIEW: ['DRAFT', 'APPROVED', 'REJECTED', 'DISCARDED'],
  APPROVED: ['DRAFT', 'PUBLISHED', 'SCHEDULED', 'DISCARDED'],
  SCHEDULED: ['PUBLISHED', 'DRAFT', 'DISCARDED'],
  PUBLISHED: ['SUPERSEDED', 'WITHDRAWN'],
  SUPERSEDED: [],
  WITHDRAWN: [],
  REJECTED: ['DRAFT', 'DISCARDED'],
  DISCARDED: [],
};
export const canTransition = (from: RevisionState, to: RevisionState): boolean => TRANSITIONS[from].includes(to);

// ───────────── roles ─────────────
export const SITE_ROLES = ['OWNER', 'AUTHOR', 'REVIEWER', 'PUBLISHER', 'BRANCH_MANAGER', 'BILLING'] as const;
export type SiteRole = (typeof SITE_ROLES)[number];
export type SiteAction = 'EDIT' | 'SUBMIT' | 'REVIEW' | 'PUBLISH' | 'ROLLBACK' | 'UNPUBLISH' | 'PREVIEW' | 'VIEW' | 'DOMAINS_BILLING';

const ALLOWED: Record<SiteAction, readonly SiteRole[]> = {
  EDIT: ['OWNER', 'AUTHOR', 'BRANCH_MANAGER'],
  SUBMIT: ['OWNER', 'AUTHOR', 'BRANCH_MANAGER'],
  REVIEW: ['OWNER', 'REVIEWER'],
  PUBLISH: ['OWNER', 'PUBLISHER'],
  ROLLBACK: ['OWNER', 'PUBLISHER'],
  UNPUBLISH: ['OWNER', 'PUBLISHER'],
  PREVIEW: ['OWNER', 'AUTHOR', 'REVIEWER', 'PUBLISHER', 'BRANCH_MANAGER'],
  VIEW: ['OWNER', 'AUTHOR', 'REVIEWER', 'PUBLISHER', 'BRANCH_MANAGER', 'BILLING'],
  DOMAINS_BILLING: ['OWNER', 'BILLING'],
};
/** Tenant actor. `roles` come from the product's own permission system (the caller lane maps them); `branchIds` scopes BRANCH_MANAGER. Being able to read a record never implies a role here. */
export interface SiteActor { sub: string; organizationIds: readonly string[]; roles: readonly SiteRole[]; branchIds?: readonly string[]; ops?: boolean; system?: boolean }

/** Role check. A BRANCH_MANAGER may act only on a site scoped to one of their branches. Platform ops may VIEW and PREVIEW but never edit or publish tenant content. */
export function mayPerform(a: SiteActor, action: SiteAction, site: { organizationId: string; branchId: string | null }): boolean {
  if (a.system) return action === 'VIEW';
  if (a.ops) return action === 'VIEW' || action === 'PREVIEW';
  if (!a.organizationIds.includes(site.organizationId)) return false;
  return a.roles.some((r) => {
    if (!ALLOWED[action].includes(r)) return false;
    if (r === 'BRANCH_MANAGER') return !!site.branchId && !!a.branchIds?.includes(site.branchId);
    return true;
  });
}

export interface SitePolicy {
  /** false (small-practice default): one person holding the roles may author, approve and publish. true: the approver must differ from the author and the publisher must publish an APPROVED revision. */
  separationOfDuties: boolean;
}
export const DEFAULT_POLICY: SitePolicy = { separationOfDuties: false };

/** Can `actor` approve this revision under `policy`? A reviewer may not approve their own authored revision when separation is on. */
export function mayApprove(policy: SitePolicy, authorSub: string, actor: SiteActor): boolean {
  return !policy.separationOfDuties || authorSub !== actor.sub;
}

// ───────────── preview links ─────────────
export const PREVIEW_TTL_MAX_S = 3600;
/** Preview token bound to one site, one revision, one viewer and an expiry. The renderer must also require the viewer to be signed in as `viewerSub`. */
export function signPreview(secret: Buffer | string, p: { siteId: string; revisionId: string; viewerSub: string; expiresAtS: number }): string {
  const body = `v1|${p.siteId}|${p.revisionId}|${p.viewerSub}|${p.expiresAtS}`;
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${Buffer.from(body).toString('base64url')}.${sig}`;
}
export type PreviewVerdict = { ok: true; siteId: string; revisionId: string; viewerSub: string } | { ok: false; reason: 'MALFORMED' | 'BAD_SIGNATURE' | 'EXPIRED' | 'WRONG_VIEWER' };
export function verifyPreview(secrets: ReadonlyArray<Buffer | string>, token: string, viewerSub: string, nowS: number): PreviewVerdict {
  const [b, sig] = token.split('.');
  if (!b || !sig) return { ok: false, reason: 'MALFORMED' };
  let body: string; try { body = Buffer.from(b, 'base64url').toString('utf8'); } catch { return { ok: false, reason: 'MALFORMED' }; }
  const parts = body.split('|');
  if (parts.length !== 5 || parts[0] !== 'v1') return { ok: false, reason: 'MALFORMED' };
  let good = false; const got = Buffer.from(sig);
  for (const s of secrets) { const want = Buffer.from(createHmac('sha256', s).update(body).digest('base64url')); if (want.length === got.length && timingSafeEqual(want, got)) good = true; }
  if (!good) return { ok: false, reason: 'BAD_SIGNATURE' };
  const exp = Number(parts[4]);
  if (!Number.isInteger(exp) || exp < nowS) return { ok: false, reason: 'EXPIRED' };
  if (parts[3] !== viewerSub) return { ok: false, reason: 'WRONG_VIEWER' };
  return { ok: true, siteId: parts[1], revisionId: parts[2], viewerSub: parts[3] };
}
