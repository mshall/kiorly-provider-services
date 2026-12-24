import { createHash } from 'node:crypto';
import { PRODUCTS, STAFF_ACTIONS, StaffWorklistError, type ProductKey, type StaffAction, type StaffRequestRow } from '../provider-sites/provider-sites-public';
import type { ActionLedger } from './ledger';

export interface WorklistSite { siteId: string; organizationId: string; branchId: string | null }
/** One product's requests. Without `act` the product is view only here: its own system does the work. */
export interface WorklistSource {
  list(siteId: string, organizationId: string, limit: number): Promise<StaffRequestRow[]>;
  get?(siteId: string, organizationId: string, requestId: string): Promise<StaffRequestRow | null>;
  act?(siteId: string, organizationId: string, requestId: string, action: StaffAction, actorSub: string): Promise<void>;
  /** Extra branches a site's requests can belong to (a radiology centre behind an organisation-wide site). */
  branchOf?(siteId: string): Promise<string | null>;
  /** A product's own staff port, asked on top of `mayWork` for every row (V6 B05). */
  mayRead?(sub: string, siteId: string, organizationId: string, branchId: string | null): Promise<boolean>;
}
export interface WorklistDeps {
  sitesOf(organizationId: string): Promise<WorklistSite[]>;
  site(siteId: string): Promise<WorklistSite | null>;
  /** Read LIVE from the relationship registry on every call: may this account run the schedule of this organisation (and branch)? */
  mayWork(sub: string, organizationId: string, branchId: string | null): Promise<boolean>;
  sources: Partial<Record<ProductKey, WorklistSource>>;
  ledger: ActionLedger;
  /** Append-only. Ids, states and codes only: never a name, phone or health detail. */
  audit(siteId: string, actorSub: string, detail: Record<string, unknown>): Promise<void>;
}

export const PER_SITE_LIMIT = 50;
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
export const AUDIT_EVENT = 'request.staff_action';

/** V6-B03: the staff side of requests sent from a provider website. Every call checks membership now; anything outside the caller's scope answers like it does not exist. */
export class SiteWorklistService {
  constructor(private readonly d: WorklistDeps) {}

  private scope(sub: string) {
    const seen = new Map<string, Promise<boolean>>();
    return (organizationId: string, branchId: string | null) => {
      const k = `${organizationId}|${branchId ?? ''}`;
      let v = seen.get(k); if (!v) { v = this.d.mayWork(sub, organizationId, branchId); seen.set(k, v); }
      return v;
    };
  }
  private async reaches(may: ReturnType<SiteWorklistService['scope']>, site: WorklistSite): Promise<boolean> {
    if (await may(site.organizationId, site.branchId)) return true;
    for (const s of Object.values(this.d.sources)) {
      const b = await s?.branchOf?.(site.siteId);
      if (b && (!site.branchId || site.branchId === b) && (await may(site.organizationId, b))) return true;
    }
    return false;
  }

  async list(sub: string, q: { organizationId: string; product?: string }) {
    if (!ID_RE.test(q.organizationId)) throw new StaffWorklistError('INPUT_INVALID');
    const wanted = q.product ? q.product.toUpperCase() : null;
    if (wanted && !(PRODUCTS as readonly string[]).includes(wanted)) throw new StaffWorklistError('INPUT_INVALID');
    const may = this.scope(sub);
    const sites: WorklistSite[] = [];
    for (const s of await this.d.sitesOf(q.organizationId)) if (s.organizationId === q.organizationId && (await this.reaches(may, s))) sites.push(s);
    // No site in reach and no right on the organisation: one answer, whether or not the organisation exists.
    if (!sites.length && !(await may(q.organizationId, null))) throw new StaffWorklistError('FORBIDDEN');
    const items: StaffRequestRow[] = []; const unavailable = new Set<ProductKey>();
    for (const site of sites) {
      for (const [product, source] of Object.entries(this.d.sources) as Array<[ProductKey, WorklistSource]>) {
        if (wanted && wanted !== product) continue;
        let rows: StaffRequestRow[];
        try { rows = await source.list(site.siteId, site.organizationId, PER_SITE_LIMIT); } catch { unavailable.add(product); continue; }
        for (const r of rows) {
          if (r.organizationId !== q.organizationId || r.siteId !== site.siteId || !(await may(r.organizationId, r.branchId ?? site.branchId))) continue;
          if (source.mayRead && !(await source.mayRead(sub, site.siteId, r.organizationId, r.branchId))) continue;
          items.push(r);
        }
      }
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      items,
      products: PRODUCTS.map((p) => ({ product: p, support: !this.d.sources[p] ? 'NOT_AVAILABLE' : this.d.sources[p]!.act ? 'ACTIONS' : 'VIEW_ONLY' })),
      unavailable: [...unavailable],
    };
  }

  async act(sub: string, i: { product: string; siteId: string; requestId: string; action: unknown; idempotencyKey: unknown }): Promise<{ item: StaffRequestRow; replayed: boolean }> {
    const product = String(i.product).toUpperCase() as ProductKey;
    const action = i.action as StaffAction;
    if (typeof i.idempotencyKey !== 'string' || !KEY_RE.test(i.idempotencyKey) || !(STAFF_ACTIONS as readonly string[]).includes(action)) throw new StaffWorklistError('INPUT_INVALID');
    const source = this.d.sources[product];
    const may = this.scope(sub);
    const site = ID_RE.test(i.siteId) && ID_RE.test(i.requestId) ? await this.d.site(i.siteId) : null;
    if (!site || !source?.get || !source.act || !(await this.reaches(may, site))) throw new StaffWorklistError('REQUEST_NOT_FOUND');
    const read = async (): Promise<StaffRequestRow> => {
      const r = await source.get!(site.siteId, site.organizationId, i.requestId);
      if (!r || r.siteId !== site.siteId || !(await may(r.organizationId, r.branchId ?? site.branchId))) throw new StaffWorklistError('REQUEST_NOT_FOUND');
      if (source.mayRead && !(await source.mayRead(sub, site.siteId, r.organizationId, r.branchId))) throw new StaffWorklistError('REQUEST_NOT_FOUND');
      return r;
    };
    await read(); // scope first: nothing is written for a request the caller cannot see
    const call = { organizationId: site.organizationId, actorSub: sub, key: i.idempotencyKey };
    const fingerprint = createHash('sha256').update(JSON.stringify([product, site.siteId, i.requestId, action])).digest('hex');
    const began = await this.d.ledger.begin({ ...call, fingerprint });
    if (began === 'MISMATCH') throw new StaffWorklistError('IDEMPOTENCY_MISMATCH');
    if (began === 'BUSY') throw new StaffWorklistError('IN_PROGRESS');
    if (began === 'REPLAY') return { item: await read(), replayed: true };
    const target = `${product}|${site.siteId}|${i.requestId}`;
    let locked = false; let applied = false;
    try {
      locked = await this.d.ledger.lock(site.organizationId, target);
      if (!locked) throw new StaffWorklistError('IN_PROGRESS');
      const before = await read();
      const base = { product, requestId: i.requestId, correlationId: before.correlationId, action, from: before.request };
      // Written before the effect: with no audit trail there is no action.
      await this.d.audit(site.siteId, sub, { ...base, outcome: 'ATTEMPT' });
      try {
        if (!before.actions.includes(action)) throw new StaffWorklistError('INVALID_TRANSITION');
        await source.act(site.siteId, site.organizationId, i.requestId, action, sub);
        applied = true;
      } catch (e) {
        await this.d.audit(site.siteId, sub, { ...base, outcome: 'REFUSED', code: codeOf(e) });
        throw e;
      }
      const after = await read();
      await this.d.audit(site.siteId, sub, { ...base, outcome: 'APPLIED', to: after.request });
      return { item: after, replayed: false };
    } finally {
      if (applied) await this.d.ledger.done(call); else await this.d.ledger.abandon(call);
      if (locked) await this.d.ledger.unlock(site.organizationId, target);
    }
  }
}
/** A stable code for the audit line; never a message (messages can carry details from other systems). */
export const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' && /^[A-Z0-9_]{1,60}$/.test(c) ? c : 'FAILED';
};
