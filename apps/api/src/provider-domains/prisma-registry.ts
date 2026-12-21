import { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { HOLDING_STATES, type BindingRecord, type DomainState, type SiteRecord, type TlsBinding } from './registry-core';
import type { HostLookup } from './resolver-core';
import { HostTakenError, SlugTakenError, VersionConflictError, type AuditEntry, type RegistryRepo, type SlugQuarantine } from './registry.port';

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const dt = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);
const isUnique = (e: unknown): boolean => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

type SiteRow = Awaited<ReturnType<PrismaService['providerSite']['findFirstOrThrow']>>;
type BindingRow = Awaited<ReturnType<PrismaService['providerDomainBinding']['findFirstOrThrow']>>;
const toSite = (r: SiteRow): SiteRecord => ({
  siteId: r.id, organizationId: r.organizationId, market: r.market, branchId: r.branchId, slug: r.slug, publication: r.publication as SiteRecord['publication'], publicationVersion: r.publicationVersion,
  entitlement: { state: r.entState as SiteRecord['entitlement']['state'], customDomain: r.entCustomDomain as SiteRecord['entitlement']['customDomain'], maxCustomHosts: r.entMaxCustomHosts, graceUntil: iso(r.entGraceUntil) },
  marketplace: r.marketplace as SiteRecord['marketplace'], createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
const toBinding = (r: BindingRow): BindingRecord => ({
  bindingId: r.id, siteId: r.siteId, host: r.host, origin: r.origin as BindingRecord['origin'], hostKind: r.hostKind as BindingRecord['hostKind'], isPrimary: r.isPrimary, state: r.state as DomainState,
  dnsTarget: r.dnsTarget, challenge: (r.challenge as BindingRecord['challenge']) ?? null, proofVerifiedAt: iso(r.proofVerifiedAt), lastCheckAt: iso(r.lastCheckAt), nextRetryAt: iso(r.nextRetryAt), retryCount: r.retryCount,
  lastError: r.lastError, tls: r.tls as unknown as TlsBinding, activatedAt: iso(r.activatedAt), detachedAt: iso(r.detachedAt), graceUntil: iso(r.graceUntil), version: r.version, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
const siteData = (p: Partial<SiteRecord>) => ({
  ...(p.organizationId !== undefined && { organizationId: p.organizationId }), ...(p.market !== undefined && { market: p.market }), ...(p.branchId !== undefined && { branchId: p.branchId }),
  ...(p.slug !== undefined && { slug: p.slug }), ...(p.publication !== undefined && { publication: p.publication }), ...(p.publicationVersion !== undefined && { publicationVersion: p.publicationVersion }),
  ...(p.entitlement !== undefined && { entState: p.entitlement.state, entCustomDomain: p.entitlement.customDomain, entMaxCustomHosts: p.entitlement.maxCustomHosts, entGraceUntil: dt(p.entitlement.graceUntil) }),
  ...(p.marketplace !== undefined && { marketplace: p.marketplace }),
});

export class PrismaRegistry implements RegistryRepo {
  constructor(private readonly db: PrismaService) {}

  async createSite(s: SiteRecord) {
    try { return toSite(await this.db.providerSite.create({ data: { ...(s.siteId ? { id: s.siteId } : {}), ...(siteData(s) as Prisma.ProviderSiteUncheckedCreateInput) } })); }
    catch (e) { if (isUnique(e)) throw new SlugTakenError(s.slug); throw e; }
  }
  async getSite(id: string) { const r = await this.db.providerSite.findUnique({ where: { id } }); return r ? toSite(r) : null; }
  async getSiteBySlug(slug: string) { const r = await this.db.providerSite.findUnique({ where: { slug } }); return r ? toSite(r) : null; }
  async listSitesByOrganization(organizationId: string) { return (await this.db.providerSite.findMany({ where: { organizationId }, orderBy: { createdAt: 'asc' } })).map(toSite); }
  async updateSite(id: string, patch: Partial<SiteRecord>) {
    try { return toSite(await this.db.providerSite.update({ where: { id }, data: { ...siteData(patch), version: { increment: 1 } } })); }
    catch (e) { if (isUnique(e) && patch.slug) throw new SlugTakenError(patch.slug); throw e; }
  }
  async insertBinding(b: BindingRecord) {
    const holds = HOLDING_STATES.includes(b.state);
    try {
      return toBinding(await this.db.providerDomainBinding.create({ data: {
        ...(b.bindingId ? { id: b.bindingId } : {}), siteId: b.siteId, host: b.host, hostKey: holds ? b.host : null, origin: b.origin, hostKind: b.hostKind, isPrimary: false, primaryKey: null, state: b.state, dnsTarget: b.dnsTarget,
        challenge: (b.challenge ?? undefined) as Prisma.InputJsonValue | undefined, proofVerifiedAt: dt(b.proofVerifiedAt), lastCheckAt: dt(b.lastCheckAt), nextRetryAt: dt(b.nextRetryAt), retryCount: b.retryCount, lastError: b.lastError,
        tls: b.tls as unknown as Prisma.InputJsonValue, activatedAt: dt(b.activatedAt), detachedAt: dt(b.detachedAt), graceUntil: dt(b.graceUntil),
      } }));
    } catch (e) { if (isUnique(e)) throw new HostTakenError(b.host); throw e; }
  }
  async getBinding(id: string) { const r = await this.db.providerDomainBinding.findUnique({ where: { id } }); return r ? toBinding(r) : null; }
  async listBindings(siteId: string) { return (await this.db.providerDomainBinding.findMany({ where: { siteId }, orderBy: { createdAt: 'asc' } })).map(toBinding); }
  async updateBinding(id: string, expectedVersion: number, p: Partial<BindingRecord>) {
    const data: Prisma.ProviderDomainBindingUncheckedUpdateManyInput = {
      ...(p.state !== undefined && { state: p.state }), ...(p.dnsTarget !== undefined && { dnsTarget: p.dnsTarget }),
      ...(p.challenge !== undefined && { challenge: (p.challenge ?? Prisma.DbNull) as never }), ...(p.proofVerifiedAt !== undefined && { proofVerifiedAt: dt(p.proofVerifiedAt) }),
      ...(p.lastCheckAt !== undefined && { lastCheckAt: dt(p.lastCheckAt) }), ...(p.nextRetryAt !== undefined && { nextRetryAt: dt(p.nextRetryAt) }), ...(p.retryCount !== undefined && { retryCount: p.retryCount }),
      ...(p.lastError !== undefined && { lastError: p.lastError }), ...(p.tls !== undefined && { tls: p.tls as unknown as Prisma.InputJsonValue }), ...(p.activatedAt !== undefined && { activatedAt: dt(p.activatedAt) }),
      ...(p.detachedAt !== undefined && { detachedAt: dt(p.detachedAt) }), ...(p.graceUntil !== undefined && { graceUntil: dt(p.graceUntil) }),
      version: { increment: 1 },
    };
    if (p.state === 'DETACHED') { data.hostKey = null; data.primaryKey = null; data.isPrimary = false; }
    const res = await this.db.providerDomainBinding.updateMany({ where: { id, version: expectedVersion }, data });
    if (res.count !== 1) throw new VersionConflictError(id);
    return toBinding(await this.db.providerDomainBinding.findUniqueOrThrow({ where: { id } }));
  }
  async setPrimary(siteId: string, bindingId: string) {
    await this.db.$transaction(async (tx) => {
      const target = await tx.providerDomainBinding.findUnique({ where: { id: bindingId } });
      if (!target || target.siteId !== siteId || target.state === 'DETACHED') throw new Error('primary must be a holding binding of the site');
      await tx.providerDomainBinding.updateMany({ where: { siteId, isPrimary: true, NOT: { id: bindingId } }, data: { isPrimary: false, primaryKey: null } });
      await tx.providerDomainBinding.update({ where: { id: bindingId }, data: { isPrimary: true, primaryKey: siteId } });
    });
  }
  async lookupHost(host: string): Promise<HostLookup | null> {
    const rows = await this.db.providerDomainBinding.findMany({ where: { host } });
    if (rows.length === 0) return null;
    const holding = rows.filter((r) => r.hostKey !== null);
    const siteId = (holding[0] ?? rows[0]).siteId;
    const site = await this.db.providerSite.findUnique({ where: { id: siteId } });
    const primary = await this.db.providerDomainBinding.findFirst({ where: { siteId, isPrimary: true, NOT: { state: 'DETACHED' } } });
    return { bindings: rows.map(toBinding), site: site ? toSite(site) : null, primaryHost: primary?.host ?? null };
  }
  async listDue(now: Date, limit: number) {
    return (await this.db.providerDomainBinding.findMany({ where: { NOT: { state: 'DETACHED' }, OR: [{ nextRetryAt: { lte: now } }, { graceUntil: { lte: now } }] }, take: limit, orderBy: { updatedAt: 'asc' } })).map(toBinding);
  }
  async addAudit(e: AuditEntry) {
    await this.db.providerDomainAudit.create({ data: { siteId: e.siteId, bindingId: e.bindingId ?? null, host: e.host ?? null, event: e.event, fromState: e.fromState ?? null, toState: e.toState ?? null, actor: e.actor, detail: (e.detail ?? undefined) as Prisma.InputJsonValue | undefined } });
  }
  async listAudit(siteId: string, limit: number) {
    const rows = await this.db.providerDomainAudit.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: limit });
    return rows.map((r) => ({ siteId: r.siteId, bindingId: r.bindingId, host: r.host, event: r.event, fromState: r.fromState, toState: r.toState, actor: r.actor, detail: (r.detail as Record<string, unknown> | null) ?? null, createdAt: r.createdAt.toISOString() }));
  }
  async quarantineSlug(q: SlugQuarantine) {
    await this.db.providerSlugQuarantine.upsert({ where: { slug: q.slug }, create: { slug: q.slug, siteId: q.siteId, until: new Date(q.until), reason: q.reason, redirectUntil: dt(q.redirectUntil) }, update: { siteId: q.siteId, until: new Date(q.until), reason: q.reason, redirectUntil: dt(q.redirectUntil) } });
  }
  async getSlugQuarantine(slug: string) { const r = await this.db.providerSlugQuarantine.findUnique({ where: { slug } }); return r ? { slug: r.slug, siteId: r.siteId, until: r.until.toISOString(), reason: r.reason, redirectUntil: iso(r.redirectUntil) } : null; }
  async clearSlugQuarantine(slug: string) { await this.db.providerSlugQuarantine.deleteMany({ where: { slug } }); }
  async takenSlugs(candidates: readonly string[], now: Date) {
    const [s, q] = await Promise.all([
      this.db.providerSite.findMany({ where: { slug: { in: [...candidates] } }, select: { slug: true } }),
      this.db.providerSlugQuarantine.findMany({ where: { slug: { in: [...candidates] }, until: { gt: now } }, select: { slug: true } }),
    ]);
    return new Set([...s.map((x) => x.slug), ...q.map((x) => x.slug)]);
  }
}
