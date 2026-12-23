import type { MediaAsset } from './dental-site-core';
import { DentalStoreConflict, type DentalSiteStore, type PurgeJob, type SiteRequestRecord, type StoredQuote } from './dental-site.ports';

/** In-memory store with the same guarantees as the Prisma one (atomic create on (siteId, requestKey), optimistic versions, organisation-scoped assets). Tests and local runs only. */
export class MemoryDentalStore implements DentalSiteStore {
  private quotes = new Map<string, StoredQuote>();
  private requests = new Map<string, SiteRequestRecord>();
  private assets = new Map<string, MediaAsset>();
  private purges = new Map<string, PurgeJob>();
  async saveQuote(q: StoredQuote) { this.quotes.set(q.quoteId, structuredClone(q)); }
  async getQuote(id: string) { const q = this.quotes.get(id); return q ? structuredClone(q) : null; }
  async createRequest(r: SiteRequestRecord) {
    const hit = [...this.requests.values()].find((x) => x.siteId === r.siteId && x.requestKey === r.requestKey);
    if (hit) return { record: structuredClone(hit), created: false };
    this.requests.set(r.requestId, structuredClone(r)); return { record: structuredClone(r), created: true };
  }
  async getRequest(siteId: string, requestId: string) { const r = this.requests.get(requestId); return r && r.siteId === siteId ? structuredClone(r) : null; }
  async findByRequestKey(siteId: string, key: string) { const r = [...this.requests.values()].find((x) => x.siteId === siteId && x.requestKey === key); return r ? structuredClone(r) : null; }
  async findByAppointment(ref: string) { const r = [...this.requests.values()].find((x) => x.appointmentRef === ref); return r ? structuredClone(r) : null; }
  async updateRequest(id: string, expectedVersion: number, patch: Partial<SiteRequestRecord>) {
    const cur = this.requests.get(id); if (!cur || cur.version !== expectedVersion) throw new DentalStoreConflict(id);
    const next = { ...cur, ...structuredClone(patch), version: cur.version + 1 } as SiteRequestRecord; this.requests.set(id, next); return structuredClone(next);
  }
  async listBySite(siteId: string, limit: number) { return [...this.requests.values()].filter((r) => r.siteId === siteId).reverse().slice(0, limit).map((r) => structuredClone(r)); }
  async listOpen(limit: number) { return [...this.requests.values()].filter((r) => !['DECLINED', 'EXPIRED', 'CANCELLED'].includes(r.journey.request)).slice(0, limit).map((r) => structuredClone(r)); }
  async putAsset(a: MediaAsset) { this.assets.set(`${a.organizationId}|${a.assetId}`, structuredClone(a)); }
  async getAsset(org: string, id: string) { const a = this.assets.get(`${org}|${id}`); return a ? structuredClone(a) : null; }
  async listAssets(org: string, ids?: readonly string[]) { return [...this.assets.values()].filter((a) => a.organizationId === org && (!ids || ids.includes(a.assetId))).map((a) => structuredClone(a)); }
  async updateAsset(org: string, id: string, expectedVersion: number, patch: Partial<MediaAsset>) {
    const cur = this.assets.get(`${org}|${id}`); if (!cur || cur.version !== expectedVersion) throw new DentalStoreConflict(id);
    const next = { ...cur, ...structuredClone(patch), version: cur.version + 1 } as MediaAsset; this.assets.set(`${org}|${id}`, next); return structuredClone(next);
  }
  async addPurge(j: PurgeJob) { this.purges.set(j.purgeId, structuredClone(j)); }
  async listPurges(state: PurgeJob['state'], limit: number) { return [...this.purges.values()].filter((j) => j.state === state).slice(0, limit).map((j) => structuredClone(j)); }
  async updatePurge(id: string, patch: Partial<PurgeJob>) { const j = this.purges.get(id); if (j) this.purges.set(id, { ...j, ...patch }); }
}
