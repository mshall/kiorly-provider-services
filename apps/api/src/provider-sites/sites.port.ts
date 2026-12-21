import type { LivePointer, RevisionRecord } from './revision-core';

export class RevisionConflictError extends Error { constructor(public readonly what: string) { super(`version conflict: ${what}`); } }
export class PublishKeyReuseError extends Error { constructor(public readonly key: string) { super(`publish key already used: ${key}`); } }

export interface SiteEvent { siteId: string; revisionId?: string | null; event: string; actor: string; detail?: Record<string, unknown> | null }

/**
 * Storage port of the publishing engine. Guarantees every implementation MUST give (Prisma: unique indexes and a transaction; memory: synchronous checks):
 *  1. insertRevision assigns the next per-site number atomically and refuses a second OPEN revision (DRAFT, IN_REVIEW, APPROVED) for the site (RevisionConflictError('open-draft')).
 *  2. updateRevision applies only if `expectedVersion` is current and bumps `version` (RevisionConflictError otherwise).
 *  3. commitPublish is one atomic step: marks the revision PUBLISHED, the previous live revision SUPERSEDED, upserts the live pointer. It applies only if the live pointer version equals
 *     `expectedLiveVersion` (null = no live pointer yet) and the revision version equals `expectedRevisionVersion`. A reused (siteId, publishKey) is PublishKeyReuseError.
 *  4. clearLive removes the pointer and marks the live revision WITHDRAWN atomically, only if `expectedLiveVersion` is current.
 */
export interface SitesRepo {
  insertRevision(r: Omit<RevisionRecord, 'number' | 'revisionId' | 'version'>): Promise<RevisionRecord>;
  getRevision(revisionId: string): Promise<RevisionRecord | null>;
  getRevisionByNumber(siteId: string, number: number): Promise<RevisionRecord | null>;
  getOpenRevision(siteId: string): Promise<RevisionRecord | null>;
  listRevisions(siteId: string, limit: number): Promise<RevisionRecord[]>;
  updateRevision(revisionId: string, expectedVersion: number, patch: Partial<Pick<RevisionRecord, 'state' | 'model' | 'contentHash' | 'reviewerSub' | 'approvedHash' | 'note' | 'baseNumber'>>): Promise<RevisionRecord>;
  getLive(siteId: string): Promise<LivePointer | null>;
  commitPublish(a: { siteId: string; revisionId: string; expectedRevisionVersion: number; expectedLiveVersion: number | null; publisherSub: string; publishKey: string; now: string }): Promise<{ revision: RevisionRecord; live: LivePointer; superseded: string | null }>;
  clearLive(a: { siteId: string; expectedLiveVersion: number }): Promise<{ withdrawn: string }>;
  markRegistryApplied(siteId: string, revisionId: string, publicationVersion: number): Promise<void>;
  listUnapplied(limit: number): Promise<LivePointer[]>;
  addEvent(e: SiteEvent): Promise<void>;
  listEvents(siteId: string, limit: number): Promise<Array<SiteEvent & { createdAt: string }>>;
}
