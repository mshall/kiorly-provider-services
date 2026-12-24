import type { RegistryRepo, SiteRecord } from '../../provider-domains/provider-domains-public';
import type { Offering, OwnerPort, ProductBindingRegistry } from '../my-website/ports';
import { SitesError, type AccessPort, type RegistryGateway } from '../provider-sites.service';
import { mayPerform, type SiteActor } from '../revision-core';
import { PRODUCTS, type ProductKey } from '../site-model';
import type { SitesRepo } from '../sites.port';
import { effectiveAffiliation, effectiveProducts, type Affiliation, type AffiliationState, type RightRule } from './rules-core';
import { GovernanceConflictError, type GovernanceStore } from './store.port';

export interface GovernanceDeps {
  store: GovernanceStore; sites: SitesRepo; registry: RegistryRepo; publisher: Pick<RegistryGateway, 'bumpPublicationVersion'>;
  access: AccessPort; owners: OwnerPort; bindings: Pick<ProductBindingRegistry, 'list'>; clock?: () => Date;
}
export type Decision = 'APPROVE' | 'REJECT' | 'REVOKE';
export type RuleScope = 'ORGANIZATION' | 'BRANCH';
const NEXT: Record<Decision, { from: readonly AffiliationState[]; to: AffiliationState }> = {
  APPROVE: { from: ['PENDING'], to: 'APPROVED' }, REJECT: { from: ['PENDING'], to: 'REJECTED' }, REVOKE: { from: ['APPROVED'], to: 'REVOKED' },
};

/** Owner-facing management of publishing rights and practitioner affiliations. The site, its organisation and its branch always come from the server, never from the request. */
export class SiteGovernanceService {
  constructor(private readonly d: GovernanceDeps) {}
  private now() { return (this.d.clock ?? (() => new Date()))().toISOString(); }

  private async site(actor: SiteActor, siteId: string): Promise<{ site: SiteRecord; actor: SiteActor }> {
    const site = await this.d.registry.getSite(siteId);
    const roles = site && actor.organizationIds.includes(site.organizationId) ? await this.d.access.currentRoles(actor.sub, site) : null;
    if (!site || roles === null) throw new SitesError('SITE_NOT_FOUND', 'site not found');
    return { site, actor: { ...actor, roles } };
  }
  private requireOwner(actor: SiteActor) { if (!actor.roles.includes('OWNER')) throw new SitesError('FORBIDDEN', 'only an organisation owner may do this', { action: 'MANAGE_ACCESS' }); }

  private async practitioners(site: SiteRecord): Promise<Offering[]> {
    const out: Offering[] = [];
    for (const b of this.d.bindings.list()) out.push(...(await b.offerings(site)).filter((o) => o.product === b.product && o.kind === 'PRACTITIONER'));
    return out;
  }

  // ───────────── affiliations ─────────────
  async listAffiliations(actor: SiteActor, siteId: string) {
    const { site } = await this.site(actor, siteId);
    const all = await this.d.store.listAffiliations(site.organizationId);
    const offered = await this.practitioners(site);
    const view = (ref: string, product: ProductKey, label: Offering['label'], offeredNow: boolean) => {
      const a = effectiveAffiliation(all, ref, site);
      return { ref, product, label, offered: offeredNow, status: a?.status ?? ('NOT_REQUESTED' as const), scope: a ? (a.branchId ? 'BRANCH' : 'ORGANIZATION') : null, version: a?.version ?? null, public: a?.status === 'APPROVED' };
    };
    const known = new Set(offered.map((o) => o.ref));
    const gone = [...new Set(all.filter((a) => !known.has(a.ref) && (a.branchId === null || a.branchId === site.branchId)).map((a) => a.ref))];
    return { practitioners: [...offered.map((o) => view(o.ref, o.product, o.label, true)), ...gone.map((r) => { const a = effectiveAffiliation(all, r, site)!; return view(r, a.product, a.label, false); })] };
  }

  /** Asking is not approving. Only a practitioner the product system offers to this site can be asked for. */
  async requestAffiliation(actor0: SiteActor, siteId: string, ref: string) {
    const { site, actor } = await this.site(actor0, siteId);
    if (!mayPerform(actor, 'EDIT', site)) throw new SitesError('FORBIDDEN', 'EDIT not permitted', { action: 'EDIT' });
    const offering = (await this.practitioners(site)).find((o) => o.ref === ref);
    if (!offering) throw new SitesError('MODEL_INVALID', 'unknown practitioner', { issues: [{ path: 'ref', code: 'PRACTITIONER_NOT_OFFERED' }] });
    const all = await this.d.store.listAffiliations(site.organizationId);
    const current = effectiveAffiliation(all, ref, site);
    if (current && (current.status === 'APPROVED' || current.status === 'PENDING')) return current;
    const own = all.find((a) => a.ref === ref && a.branchId === site.branchId);
    const next: Affiliation = { organizationId: site.organizationId, branchId: site.branchId, ref, product: offering.product, label: offering.label, status: 'PENDING', requestedBy: actor.sub, decidedBy: null, version: (own?.version ?? 0) + 1, updatedAt: this.now() };
    await this.save(next, own?.version ?? null);
    await this.audit(siteId, 'AFFILIATION_REQUESTED', actor.sub, { ref, product: offering.product });
    return next;
  }

  async decideAffiliation(actor0: SiteActor, siteId: string, p: { ref: string; decision: Decision; expectedVersion: number }) {
    const { site, actor } = await this.site(actor0, siteId);
    this.requireOwner(actor);
    const all = await this.d.store.listAffiliations(site.organizationId);
    const cur = effectiveAffiliation(all, p.ref, site);
    if (!cur) throw new SitesError('BAD_STATE', 'nothing has been requested for this practitioner');
    // A branch site acting on an organisation-wide record writes its own branch record, leaving other branches as they are.
    const own = cur.branchId === site.branchId ? cur : null;
    if (p.expectedVersion !== cur.version) throw new SitesError('VERSION_CONFLICT', 'changed by someone else; reload and retry');
    if (!NEXT[p.decision].from.includes(cur.status)) throw new SitesError('BAD_STATE', `cannot ${p.decision.toLowerCase()} a ${cur.status.toLowerCase()} affiliation`);
    const next: Affiliation = { ...cur, branchId: site.branchId, status: NEXT[p.decision].to, decidedBy: actor.sub, version: own ? own.version + 1 : 1, updatedAt: this.now() };
    await this.save(next, own?.version ?? null);
    // Revoking for the whole organisation also ends every branch approval of the same practitioner.
    if (p.decision === 'REVOKE' && site.branchId === null) {
      for (const a of all) if (a.ref === p.ref && a.branchId !== null && (a.status === 'APPROVED' || a.status === 'PENDING')) await this.save({ ...a, status: 'REVOKED', decidedBy: actor.sub, version: a.version + 1, updatedAt: this.now() }, a.version);
    }
    await this.audit(siteId, `AFFILIATION_${next.status}`, actor.sub, { ref: p.ref, product: next.product });
    const purged = p.decision === 'REJECT' ? [] : await this.purge(site);
    return { ...next, purged };
  }
  private async save(a: Affiliation, expected: number | null) {
    try { await this.d.store.saveAffiliation(a, expected); } catch (e) { if (e instanceof GovernanceConflictError) throw new SitesError('VERSION_CONFLICT', 'changed by someone else; reload and retry'); throw e; }
  }
  /** Published sites of the organisation get a new publication version, so no cache keeps a link that changed. The public read itself is always fresh. */
  private async purge(site: SiteRecord): Promise<string[]> {
    const out: string[] = [];
    for (const s of await this.d.registry.listSitesByOrganization(site.organizationId)) {
      if (s.publication !== 'PUBLISHED') continue;
      try { out.push(...(await this.d.publisher.bumpPublicationVersion(s.siteId, 'affiliation')).purged); }
      catch (e) { await this.audit(s.siteId, 'REGISTRY_PENDING', 'system', { error: e instanceof Error ? e.message : 'unknown' }); }
    }
    return out;
  }

  // ───────────── publishing rights ─────────────
  async listRights(actor0: SiteActor, siteId: string) {
    const { site, actor } = await this.site(actor0, siteId);
    const rules = await this.d.store.listRights(site.organizationId);
    const mine = actor.roles.includes('OWNER') ? null : effectiveProducts(rules, actor.sub, site);
    // Owners see the organisation defaults and this site's branch rules; everyone else only what applies to themselves.
    return { yourProducts: mine ? [...mine] : null, rules: actor.roles.includes('OWNER') ? rules.filter((r) => r.branchId === null || r.branchId === site.branchId) : [] };
  }
  /** `products` null removes the rule (back to the next less specific one). An empty list is an explicit "no product". */
  async setRight(actor0: SiteActor, siteId: string, p: { scope: RuleScope; sub: string | null; products: string[] | null }) {
    const { site, actor } = await this.site(actor0, siteId);
    this.requireOwner(actor);
    if (p.scope === 'BRANCH' && !site.branchId) throw new SitesError('MODEL_INVALID', 'a branch rule needs a branch site', { issues: [{ path: 'scope', code: 'BRANCH_REQUIRED' }] });
    if (p.sub && !(await this.d.owners.isMember(p.sub, site.organizationId))) throw new SitesError('FORBIDDEN', 'rights can only be set for members of the organisation', { action: 'MANAGE_ACCESS' });
    if (p.products?.some((x) => !(PRODUCTS as readonly string[]).includes(x))) throw new SitesError('MODEL_INVALID', 'unknown product', { issues: [{ path: 'products', code: 'UNKNOWN_PRODUCT' }] });
    const branchId = p.scope === 'BRANCH' ? site.branchId : null;
    let rule: RightRule | null = null;
    if (p.products === null) await this.d.store.removeRight(site.organizationId, branchId, p.sub);
    else { rule = { organizationId: site.organizationId, branchId, sub: p.sub, products: [...new Set(p.products as ProductKey[])], updatedBy: actor.sub }; await this.d.store.putRight(rule); }
    await this.audit(siteId, 'PUBLISHING_RIGHT_SET', actor.sub, { scope: p.scope, sub: p.sub, products: p.products });
    return { rule };
  }
  private async audit(siteId: string, event: string, actor: string, detail: Record<string, unknown>) { await this.d.sites.addEvent({ siteId, event, actor, detail }); }
}
