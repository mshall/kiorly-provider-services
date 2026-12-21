import type { CentreLink, RadiologySiteStore, RecordKind } from './radiology-site.ports';

/** In-memory store for unit tests. Same semantics as the SQL store: insert-if-absent and compare-and-set on version. */
export class MemoryRadiologySiteStore implements RadiologySiteStore {
  private readonly links = new Map<string, CentreLink>();
  private readonly rows = new Map<string, { data: unknown; version: number; status: string | null }>();
  private k = (kind: RecordKind, scope: string, key: string): string => `${kind}|${scope}|${key}`;
  async centreLink(siteId: string) { return this.links.get(siteId) ?? null; }
  async saveCentreLink(l: CentreLink) { this.links.set(l.siteId, { ...l }); }
  async create<T>(kind: RecordKind, scope: string, key: string, data: T, status?: string) {
    const id = this.k(kind, scope, key); if (this.rows.has(id)) return false;
    this.rows.set(id, { data: structuredClone(data), version: 1, status: status ?? null }); return true;
  }
  async read<T>(kind: RecordKind, scope: string, key: string) { const r = this.rows.get(this.k(kind, scope, key)); return r ? { data: structuredClone(r.data) as T, version: r.version } : null; }
  async update<T>(kind: RecordKind, scope: string, key: string, data: T, expectedVersion: number, status?: string) {
    const id = this.k(kind, scope, key); const r = this.rows.get(id);
    if (!r || r.version !== expectedVersion) return false;
    this.rows.set(id, { data: structuredClone(data), version: r.version + 1, status: status ?? r.status }); return true;
  }
  async list<T>(kind: RecordKind, scope: string, f?: { status?: string; keyPrefix?: string; limit?: number }) {
    const pre = `${kind}|${scope}|`;
    return [...this.rows.entries()].filter(([id, r]) => id.startsWith(pre) && (!f?.status || r.status === f.status) && (!f?.keyPrefix || id.slice(pre.length).startsWith(f.keyPrefix)))
      .slice(0, f?.limit ?? 200).map(([id, r]) => ({ key: id.slice(pre.length), data: structuredClone(r.data) as T, version: r.version }));
  }
}
