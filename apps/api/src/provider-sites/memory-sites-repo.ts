import { randomUUID } from 'node:crypto';
import { IMMUTABLE_STATES, OPEN_STATES, type LivePointer, type RevisionRecord } from './revision-core';
import { PublishKeyReuseError, RevisionConflictError, type SiteEvent, type SitesRepo } from './sites.port';

/** In-memory store with the same guarantees as the SQL one. Unit tests and local fixtures only. */
export class MemorySitesRepo implements SitesRepo {
  readonly revisions = new Map<string, RevisionRecord>();
  readonly live = new Map<string, LivePointer>();
  readonly events: Array<SiteEvent & { createdAt: string }> = [];
  constructor(private readonly clock: () => Date = () => new Date()) {}
  private c<T>(v: T): T { return structuredClone(v); }
  private forSite(siteId: string) { return [...this.revisions.values()].filter((r) => r.siteId === siteId); }

  async insertRevision(r: Omit<RevisionRecord, 'number' | 'revisionId' | 'version'>) {
    if (OPEN_STATES.includes(r.state) && this.forSite(r.siteId).some((x) => OPEN_STATES.includes(x.state))) throw new RevisionConflictError('open-draft');
    const number = this.forSite(r.siteId).reduce((m, x) => Math.max(m, x.number), 0) + 1;
    const rec: RevisionRecord = this.c({ ...r, number, revisionId: randomUUID(), version: 1 });
    this.revisions.set(rec.revisionId, rec); return this.c(rec);
  }
  async getRevision(id: string) { const r = this.revisions.get(id); return r ? this.c(r) : null; }
  async getRevisionByNumber(siteId: string, number: number) { const r = this.forSite(siteId).find((x) => x.number === number); return r ? this.c(r) : null; }
  async getOpenRevision(siteId: string) { const r = this.forSite(siteId).find((x) => OPEN_STATES.includes(x.state)); return r ? this.c(r) : null; }
  async listRevisions(siteId: string, limit: number) { return this.forSite(siteId).sort((a, b) => b.number - a.number).slice(0, limit).map((r) => this.c(r)); }
  async updateRevision(id: string, expectedVersion: number, patch: Partial<RevisionRecord>) {
    const cur = this.revisions.get(id); if (!cur) throw new Error('revision not found');
    if (cur.version !== expectedVersion) throw new RevisionConflictError(id);
    if (IMMUTABLE_STATES.includes(cur.state) && (patch.model !== undefined || patch.contentHash !== undefined)) throw new RevisionConflictError('immutable');
    if (patch.state && OPEN_STATES.includes(patch.state) && !OPEN_STATES.includes(cur.state) && this.forSite(cur.siteId).some((x) => OPEN_STATES.includes(x.state))) throw new RevisionConflictError('open-draft');
    const next = { ...cur, ...this.c(patch), version: cur.version + 1, updatedAt: this.clock().toISOString() } as RevisionRecord;
    this.revisions.set(id, next); return this.c(next);
  }
  async getLive(siteId: string) { const l = this.live.get(siteId); return l ? this.c(l) : null; }
  async commitPublish(a: Parameters<SitesRepo['commitPublish']>[0]) {
    const rev = this.revisions.get(a.revisionId); if (!rev || rev.siteId !== a.siteId) throw new Error('revision not found');
    const live = this.live.get(a.siteId);
    if ((live?.version ?? null) !== a.expectedLiveVersion) throw new RevisionConflictError('live');
    if (rev.version !== a.expectedRevisionVersion) throw new RevisionConflictError(a.revisionId);
    if (this.forSite(a.siteId).some((x) => x.publishKey === a.publishKey && x.revisionId !== rev.revisionId)) throw new PublishKeyReuseError(a.publishKey);
    let superseded: string | null = null;
    if (live) { const prev = this.revisions.get(live.revisionId); if (prev) { prev.state = 'SUPERSEDED'; prev.version += 1; superseded = prev.revisionId; } }
    rev.state = 'PUBLISHED'; rev.publisherSub = a.publisherSub; rev.publishKey = a.publishKey; rev.publishedAt = a.now; rev.version += 1; rev.updatedAt = a.now;
    const pointer: LivePointer = { siteId: a.siteId, revisionId: rev.revisionId, revisionNumber: rev.number, appliedPublicationVersion: null, publishedAt: a.now, version: (live?.version ?? 0) + 1 };
    this.live.set(a.siteId, pointer);
    return { revision: this.c(rev), live: this.c(pointer), superseded };
  }
  async clearLive(a: { siteId: string; expectedLiveVersion: number }) {
    const live = this.live.get(a.siteId); if (!live || live.version !== a.expectedLiveVersion) throw new RevisionConflictError('live');
    const rev = this.revisions.get(live.revisionId); if (rev) { rev.state = 'WITHDRAWN'; rev.version += 1; }
    this.live.delete(a.siteId); return { withdrawn: live.revisionId };
  }
  async markRegistryApplied(siteId: string, revisionId: string, v: number) { const l = this.live.get(siteId); if (l && l.revisionId === revisionId) { l.appliedPublicationVersion = v; } }
  async listUnapplied(limit: number) { return [...this.live.values()].filter((l) => l.appliedPublicationVersion === null).slice(0, limit).map((l) => this.c(l)); }
  async addEvent(e: SiteEvent) { this.events.push({ ...this.c(e), createdAt: this.clock().toISOString() }); }
  async listEvents(siteId: string, limit: number) { return this.events.filter((e) => e.siteId === siteId && !e.event.startsWith('request.') && !e.event.startsWith('measure.')).slice(-limit).reverse().map((e) => this.c(e)); }
}
