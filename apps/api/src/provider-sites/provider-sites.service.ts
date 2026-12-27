import { randomUUID } from 'node:crypto';
import type { SiteRecord } from '../provider-domains/provider-domains-public';
import {
  DEFAULT_POLICY, OPEN_STATES, mayApprove, mayPerform, signPreview, verifyPreview, PREVIEW_TTL_MAX_S,
  type LivePointer, type RevisionRecord, type SiteAction, type SiteActor, type SitePolicy, type SiteRole,
} from './revision-core';
import { SITE_MODEL_SCHEMA, checkPublishContext, missingTranslations, contentHash, diffModels, presetModel, projectPublic, validateSiteModel, type Blocker, type Issue, type PresetSeed, type ProductKey, type PublicProjection, type PublishContext, type SiteModel, type I18nText } from './site-model';
import { PublishKeyReuseError, RevisionConflictError, type SitesRepo } from './sites.port';

export type SitesErrorCode =
  | 'SITE_NOT_FOUND' | 'FORBIDDEN' | 'PERMISSION_REVOKED' | 'REVISION_NOT_FOUND' | 'REVISION_NOT_OPEN' | 'OPEN_DRAFT_EXISTS' | 'NO_OPEN_DRAFT' | 'VERSION_CONFLICT' | 'MODEL_INVALID' | 'IDENTITY_MISMATCH'
  | 'PUBLISH_BLOCKED' | 'SITE_SUSPENDED' | 'NEEDS_REVIEW' | 'SELF_APPROVAL' | 'BAD_STATE' | 'HASH_MISMATCH' | 'PUBLISH_KEY_REUSED' | 'NOT_ROLLBACKABLE' | 'NOTHING_LIVE' | 'PREVIEW_INVALID' | 'UNSUPPORTED' | 'REGISTRY_PENDING';
export class SitesError extends Error { constructor(public readonly code: SitesErrorCode, message: string, public readonly detail?: Record<string, unknown>) { super(message); } }

/** What the engine needs from the V5-A registry. Implemented over ProviderDomainsService with a system actor (see registry-gateway.ts). */
export interface RegistryGateway {
  getSite(siteId: string): Promise<SiteRecord | null>;
  setPublication(siteId: string, publication: SiteRecord['publication']): Promise<{ publicationVersion: number; purged: string[] }>;
  bumpPublicationVersion(siteId: string, reason: string): Promise<{ publicationVersion: number; purged: string[] }>;
}
/** Server-side truth for entitlements, media rights and profile prerequisites. Implemented per product by the lane that owns the data; the engine never trusts the stored model for these. */
export interface ContextPort {
  publishContext(site: SiteRecord, model: SiteModel): Promise<PublishContext>;
  /** Labels of the offerings the public page can list, so publishing can block untranslated ones. Absent = there are none. */
  offeringLabels?(site: SiteRecord, model: SiteModel): Promise<ReadonlyArray<{ ref: string; label: I18nText }>>;
}
/** Fresh role lookup. Called at the start of a protected action and again right before the commit, so a revoked permission stops a publish in flight. Return null for "no longer a member". */
export interface AccessPort {
  currentRoles(sub: string, site: SiteRecord): Promise<readonly SiteRole[] | null>;
  /** V6 B14: the products this member may publish on this site. null = not narrowed. */
  publishableProducts?(sub: string, site: SiteRecord): Promise<ReadonlySet<ProductKey> | null>;
}

export interface SitesConfig { previewSecrets: ReadonlyArray<string>; policyFor?: (site: SiteRecord) => SitePolicy | Promise<SitePolicy>; historyLimit?: number }
const HISTORY_DEFAULT = 50;

export interface PublishResult { revision: RevisionRecord; live: LivePointer; registryApplied: boolean; publicationVersion: number | null; purged: string[]; replay: boolean }

export class ProviderSitesService {
  constructor(
    private readonly repo: SitesRepo, private readonly registry: RegistryGateway, private readonly ctx: ContextPort, private readonly access: AccessPort,
    private readonly cfg: SitesConfig, private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Declared capabilities of engine v1, so editors and lanes never guess. */
  readonly capabilities = { scheduledPublish: { supported: false, reason: 'v1 publishes immediately; scheduling needs a durable job and is a later extension' }, previewLinks: true, rollback: true, separationOfDuties: 'POLICY', changeComparison: true } as const;

  // ───────────── access ─────────────
  private async siteFor(actor: SiteActor, siteId: string): Promise<SiteRecord> {
    const site = await this.registry.getSite(siteId);
    // Same answer for "no such site" and "someone else's site": no existence oracle across tenants.
    if (!site || !(actor.ops || actor.system || actor.organizationIds.includes(site.organizationId))) throw new SitesError('SITE_NOT_FOUND', 'site not found');
    return site;
  }
  private async policy(site: SiteRecord): Promise<SitePolicy> { return (await this.cfg.policyFor?.(site)) ?? DEFAULT_POLICY; }
  private async require(actor: SiteActor, action: SiteAction, site: SiteRecord, fresh = true): Promise<SiteActor> {
    let a = actor;
    if (fresh && !actor.ops && !actor.system) {
      const roles = await this.access.currentRoles(actor.sub, site);
      if (roles === null) throw new SitesError('PERMISSION_REVOKED', 'membership revoked');
      a = { ...actor, roles };
    }
    if (!mayPerform(a, action, site)) throw new SitesError('FORBIDDEN', `${action} not permitted`, { action });
    return a;
  }
  /** V6 B14: publishing, restoring or withdrawing changes every product of the models involved, so the member needs the right for each. Read fresh, right before the write. */
  private async requireProducts(actor: SiteActor, site: SiteRecord, models: ReadonlyArray<SiteModel>): Promise<void> {
    if (actor.ops || actor.system || !this.access.publishableProducts) return;
    const allowed = await this.access.publishableProducts(actor.sub, site);
    if (allowed === null) return;
    const missing = [...new Set(models.flatMap((m) => m.products.filter((p) => p.enabled).map((p) => p.product)))].filter((p) => !allowed.has(p));
    if (missing.length) throw new SitesError('FORBIDDEN', 'you may not publish every product on this site', { action: 'PUBLISH_PRODUCT', products: missing });
  }
  private async liveModel(siteId: string): Promise<SiteModel[]> {
    const live = await this.repo.getLive(siteId);
    return live ? [(await this.rev(siteId, live.revisionId)).model] : [];
  }
  private async event(siteId: string, event: string, actor: string, revisionId: string | null, detail?: Record<string, unknown>) { await this.repo.addEvent({ siteId, revisionId, event, actor, detail: detail ?? null }); }
  private async rev(siteId: string, revisionId: string): Promise<RevisionRecord> {
    const r = await this.repo.getRevision(revisionId);
    if (!r || r.siteId !== siteId) throw new SitesError('REVISION_NOT_FOUND', 'revision not found');
    return r;
  }
  private async write<T>(p: Promise<T>): Promise<T> {
    try { return await p; } catch (e) { if (e instanceof RevisionConflictError) throw new SitesError(e.what === 'open-draft' ? 'OPEN_DRAFT_EXISTS' : 'VERSION_CONFLICT', e.what === 'open-draft' ? 'an open draft already exists' : 'changed by someone else; reload and retry', { what: e.what }); throw e; }
  }
  private assertModel(site: SiteRecord, model: unknown): asserts model is SiteModel {
    const issues = validateSiteModel(model);
    if (issues.length) throw new SitesError('MODEL_INVALID', 'site model rejected', { issues });
    const m = model as SiteModel;
    if (m.identity.organizationId !== site.organizationId || (m.identity.branchId ?? null) !== (site.branchId ?? null)) throw new SitesError('IDENTITY_MISMATCH', 'model identity must equal the site identity');
  }

  // ───────────── editing ─────────────
  /** Returns the open revision or creates one from the live model (or a preset on first use). Idempotent. */
  async openDraft(actor: SiteActor, siteId: string, opts: { preset?: { product: ProductKey; seed: Omit<PresetSeed, 'organizationId' | 'branchId'> } } = {}): Promise<RevisionRecord> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'EDIT', site);
    const open = await this.repo.getOpenRevision(siteId); if (open) return open;
    const live = await this.repo.getLive(siteId);
    let model: SiteModel; let base: number | null = null;
    if (live) { const lr = await this.rev(siteId, live.revisionId); model = structuredClone(lr.model); base = lr.number; }
    else if (opts.preset) model = presetModel(opts.preset.product, { ...opts.preset.seed, organizationId: site.organizationId, branchId: site.branchId });
    else throw new SitesError('NO_OPEN_DRAFT', 'no live revision to start from; pass a preset');
    this.assertModel(site, model);
    const now = this.clock().toISOString();
    const r = await this.write(this.repo.insertRevision({ siteId, state: 'DRAFT', kind: 'EDIT', rollbackOfNumber: null, baseNumber: base, schemaVersion: SITE_MODEL_SCHEMA, model, contentHash: contentHash(model), authorSub: actor.sub, reviewerSub: null, approvedHash: null, publisherSub: null, publishKey: null, note: null, createdAt: now, updatedAt: now, publishedAt: null }));
    await this.event(siteId, 'DRAFT_OPENED', actor.sub, r.revisionId, { base });
    return r;
  }
  /** Optimistic save: two editors who read the same version cannot both write. Editing an IN_REVIEW or APPROVED revision returns it to DRAFT (approval is void). */
  async saveDraft(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number; model: unknown }): Promise<RevisionRecord> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'EDIT', site);
    const cur = await this.rev(siteId, p.revisionId);
    if (!OPEN_STATES.includes(cur.state)) throw new SitesError('REVISION_NOT_OPEN', 'revision is closed');
    this.assertModel(site, p.model);
    const next = await this.write(this.repo.updateRevision(cur.revisionId, p.expectedVersion, { model: p.model, contentHash: contentHash(p.model), state: 'DRAFT', approvedHash: null, reviewerSub: null }));
    await this.event(siteId, 'DRAFT_SAVED', actor.sub, cur.revisionId, { hash: next.contentHash });
    return next;
  }
  async discardDraft(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number }): Promise<RevisionRecord> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'EDIT', site);
    const cur = await this.rev(siteId, p.revisionId);
    if (!OPEN_STATES.includes(cur.state)) throw new SitesError('REVISION_NOT_OPEN', 'revision is closed');
    const r = await this.write(this.repo.updateRevision(cur.revisionId, p.expectedVersion, { state: 'DISCARDED' }));
    await this.event(siteId, 'DRAFT_DISCARDED', actor.sub, cur.revisionId); return r;
  }
  async submitForReview(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number; note?: string }): Promise<RevisionRecord> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'SUBMIT', site);
    const cur = await this.rev(siteId, p.revisionId);
    if (cur.state !== 'DRAFT') throw new SitesError('BAD_STATE', 'only a draft can be submitted');
    const r = await this.write(this.repo.updateRevision(cur.revisionId, p.expectedVersion, { state: 'IN_REVIEW', note: p.note?.slice(0, 500) ?? null }));
    await this.event(siteId, 'SUBMITTED', actor.sub, cur.revisionId); return r;
  }
  async review(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number; decision: 'APPROVE' | 'REJECT'; note?: string }): Promise<RevisionRecord> {
    const site = await this.siteFor(actor, siteId); const a = await this.require(actor, 'REVIEW', site);
    const cur = await this.rev(siteId, p.revisionId);
    if (cur.state !== 'IN_REVIEW') throw new SitesError('BAD_STATE', 'only a submitted revision can be reviewed');
    if (p.decision === 'APPROVE' && !mayApprove(await this.policy(site), cur.authorSub, a)) throw new SitesError('SELF_APPROVAL', 'the author cannot approve their own revision under this policy');
    const r = await this.write(this.repo.updateRevision(cur.revisionId, p.expectedVersion, p.decision === 'APPROVE' ? { state: 'APPROVED', reviewerSub: actor.sub, approvedHash: cur.contentHash, note: p.note?.slice(0, 500) ?? cur.note } : { state: 'REJECTED', reviewerSub: actor.sub, note: p.note?.slice(0, 500) ?? cur.note }));
    await this.event(siteId, p.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', actor.sub, cur.revisionId); return r;
  }

  // ───────────── read side for the editor ─────────────
  async history(actor: SiteActor, siteId: string): Promise<{ live: LivePointer | null; revisions: Array<Omit<RevisionRecord, 'model'>> }> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'VIEW', site, false);
    const revisions = (await this.repo.listRevisions(siteId, this.cfg.historyLimit ?? HISTORY_DEFAULT)).map(({ model: _m, ...rest }) => rest);
    return { live: await this.repo.getLive(siteId), revisions };
  }
  async compare(actor: SiteActor, siteId: string, revisionId: string, againstNumber?: number): Promise<Array<{ path: string; change: 'ADDED' | 'REMOVED' | 'CHANGED' }>> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'VIEW', site, false);
    const r = await this.rev(siteId, revisionId);
    let against: RevisionRecord | null = null;
    if (againstNumber !== undefined) against = await this.repo.getRevisionByNumber(siteId, againstNumber);
    else { const live = await this.repo.getLive(siteId); if (live) against = await this.repo.getRevision(live.revisionId); }
    return diffModels(against?.model ?? {}, r.model);
  }
  /** Exact blockers (with fix links) for the quick launch and the publish button, without changing anything. */
  async readiness(actor: SiteActor, siteId: string, revisionId: string): Promise<{ ready: boolean; blockers: Blocker[]; issues: Issue[] }> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'VIEW', site, false);
    const r = await this.rev(siteId, revisionId);
    const issues = validateSiteModel(r.model);
    const blockers = issues.length ? [] : await this.publishBlockers(site, r.model);
    if (site.publication === 'SUSPENDED') blockers.push({ code: 'SITE_SUSPENDED' });
    return { ready: issues.length === 0 && blockers.length === 0, blockers, issues };
  }

  /** Everything that stops this model from going live now. Offering labels come from the product systems, so they are checked here and not in the pure model check. */
  private async publishBlockers(site: SiteRecord, model: SiteModel): Promise<Blocker[]> {
    const c = await this.ctx.publishContext(site, model);
    const blockers = checkPublishContext(model, c);
    const p = projectPublic(model, { siteId: site.siteId, revisionNumber: 0, publicationVersion: 0 }, c);
    const refs = new Set(p.pages.flatMap((pg) => pg.sections.flatMap((s) => s.refs ?? [])));
    if (!refs.size || !this.ctx.offeringLabels) return blockers;
    for (const o of await this.ctx.offeringLabels(site, model)) {
      if (refs.has(o.ref)) blockers.push(...missingTranslations(p.locales, o.label, `offerings[${o.ref}].label`));
    }
    return blockers;
  }

  // ───────────── preview ─────────────
  /** Preview link restricted to one authorised viewer, one revision, short expiry. Unpublished content is never reachable without it. */
  async issuePreview(actor: SiteActor, siteId: string, p: { revisionId: string; viewerSub: string; ttlSeconds?: number }): Promise<{ token: string; expiresAt: string }> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'PREVIEW', site);
    const r = await this.rev(siteId, p.revisionId);
    const ttl = Math.min(Math.max(Math.floor(p.ttlSeconds ?? 900), 60), PREVIEW_TTL_MAX_S);
    const exp = Math.floor(this.clock().getTime() / 1000) + ttl;
    return { token: signPreview(this.cfg.previewSecrets[0], { siteId, revisionId: r.revisionId, viewerSub: p.viewerSub, expiresAtS: exp }), expiresAt: new Date(exp * 1000).toISOString() };
  }
  /** Renderer side: verify the token AND that the viewer is signed in as the token's viewer. Returns the projection of that revision as it would publish now. */
  async previewProjection(token: string, viewerSub: string): Promise<PublicProjection> {
    const v = verifyPreview(this.cfg.previewSecrets, token, viewerSub, Math.floor(this.clock().getTime() / 1000));
    if (!v.ok) throw new SitesError('PREVIEW_INVALID', 'preview link is not valid', { reason: v.reason });
    const site = await this.registry.getSite(v.siteId); if (!site) throw new SitesError('PREVIEW_INVALID', 'preview link is not valid');
    const r = await this.repo.getRevision(v.revisionId); if (!r || r.siteId !== site.siteId) throw new SitesError('PREVIEW_INVALID', 'preview link is not valid');
    const c = await this.ctx.publishContext(site, r.model);
    return projectPublic(r.model, { siteId: site.siteId, revisionNumber: r.number, publicationVersion: site.publicationVersion }, c);
  }

  // ───────────── publish, rollback, unpublish ─────────────
  async publish(actor: SiteActor, siteId: string, p: { revisionId: string; publishKey: string }): Promise<PublishResult> {
    if (!p.publishKey || p.publishKey.length < 8 || p.publishKey.length > 80) throw new SitesError('BAD_STATE', 'publishKey (8 to 80 chars) is required for idempotent publishing');
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'PUBLISH', site);
    const r = await this.rev(siteId, p.revisionId);
    return this.doPublish(actor, 'PUBLISH', site, r, p.publishKey);
  }

  private async doPublish(actor: SiteActor, action: 'PUBLISH' | 'ROLLBACK', site: SiteRecord, r: RevisionRecord, publishKey: string): Promise<PublishResult> {
    if (r.state === 'PUBLISHED' && r.publishKey === publishKey) { // replay of a finished publish: return the same result, make sure the registry step is done
      const live = (await this.repo.getLive(site.siteId))!;
      const sync = await this.syncRegistry(site.siteId, live, 'replay');
      return { revision: r, live: (await this.repo.getLive(site.siteId)) ?? live, ...sync, replay: true };
    }
    if (!OPEN_STATES.includes(r.state)) throw new SitesError('REVISION_NOT_OPEN', 'revision is closed');
    if (site.publication === 'SUSPENDED') throw new SitesError('SITE_SUSPENDED', 'site is suspended by the platform');
    const policy = await this.policy(site);
    if (action === 'PUBLISH' && policy.separationOfDuties) {
      if (r.state !== 'APPROVED' || r.approvedHash !== r.contentHash) throw new SitesError('NEEDS_REVIEW', 'this site requires an approved revision');
      if (r.reviewerSub === r.authorSub) throw new SitesError('SELF_APPROVAL', 'approver must differ from author');
    }
    if (contentHash(r.model) !== r.contentHash) throw new SitesError('HASH_MISMATCH', 'stored content does not match its hash');
    this.assertModel(site, r.model);
    const blockers = await this.publishBlockers(site, r.model);
    if (blockers.length) throw new SitesError('PUBLISH_BLOCKED', 'publish is blocked', { blockers });
    const live = await this.repo.getLive(site.siteId);
    await this.requireProducts(actor, site, [r.model, ...(await this.liveModel(site.siteId))]);
    await this.require(actor, action, site); // permission revoked while we validated: nothing has been written yet
    let committed;
    try { committed = await this.repo.commitPublish({ siteId: site.siteId, revisionId: r.revisionId, expectedRevisionVersion: r.version, expectedLiveVersion: live?.version ?? null, publisherSub: actor.sub, publishKey, now: this.clock().toISOString() }); }
    catch (e) {
      if (e instanceof PublishKeyReuseError) throw new SitesError('PUBLISH_KEY_REUSED', 'publish key was used for another revision');
      if (e instanceof RevisionConflictError) throw new SitesError('VERSION_CONFLICT', 'someone else changed this site; reload and retry', { what: e.what });
      throw e;
    }
    await this.event(site.siteId, action === 'ROLLBACK' ? 'ROLLED_BACK' : 'PUBLISHED', actor.sub, r.revisionId, { number: committed.revision.number, superseded: committed.superseded, rollbackOf: committed.revision.rollbackOfNumber });
    const sync = await this.syncRegistry(site.siteId, committed.live, action === 'ROLLBACK' ? 'rollback' : 'publish');
    return { revision: committed.revision, live: (await this.repo.getLive(site.siteId)) ?? committed.live, ...sync, replay: false };
  }

  /** Make the V5-A registry reflect the live revision: publish if not yet PUBLISHED, otherwise bump the publication version and purge. Failure leaves the pointer "unapplied" for `reconcile`. */
  private async syncRegistry(siteId: string, live: LivePointer, reason: string): Promise<{ registryApplied: boolean; publicationVersion: number | null; purged: string[] }> {
    if (live.appliedPublicationVersion !== null) return { registryApplied: true, publicationVersion: live.appliedPublicationVersion, purged: [] };
    try {
      const site = await this.registry.getSite(siteId);
      const res = site?.publication === 'PUBLISHED' ? await this.registry.bumpPublicationVersion(siteId, reason) : await this.registry.setPublication(siteId, 'PUBLISHED');
      await this.repo.markRegistryApplied(siteId, live.revisionId, res.publicationVersion);
      return { registryApplied: true, publicationVersion: res.publicationVersion, purged: res.purged };
    } catch (e) {
      await this.event(siteId, 'REGISTRY_PENDING', 'system', live.revisionId, { error: e instanceof Error ? e.message : 'unknown' });
      return { registryApplied: false, publicationVersion: null, purged: [] };
    }
  }
  /** Sweeper: finish registry steps left pending by a failure between commit and registry update. Idempotent. */
  async reconcile(limit = 50): Promise<{ applied: number; pending: number }> {
    let applied = 0; let pending = 0;
    for (const live of await this.repo.listUnapplied(limit)) { const r = await this.syncRegistry(live.siteId, live, 'reconcile'); r.registryApplied ? applied++ : pending++; }
    return { applied, pending };
  }

  /**
   * Presentation-only rollback: a NEW revision copying revision `toNumber`, then the full publish checks with CURRENT entitlements, licences and media consents.
   * It never touches bookings, payments, grants or clinical records (the engine has no handle on them). Refused while another draft is open (discard or publish it first).
   */
  async rollback(actor: SiteActor, siteId: string, p: { toNumber: number; publishKey: string }): Promise<PublishResult> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'ROLLBACK', site);
    const target = await this.repo.getRevisionByNumber(siteId, p.toNumber);
    if (!target || !['PUBLISHED', 'SUPERSEDED', 'WITHDRAWN'].includes(target.state)) throw new SitesError('NOT_ROLLBACKABLE', 'only a previously published revision can be restored');
    const now = this.clock().toISOString();
    const created = await this.write(this.repo.insertRevision({ siteId, state: 'APPROVED', kind: 'ROLLBACK', rollbackOfNumber: target.number, baseNumber: (await this.repo.getLive(siteId)) ? (await this.rev(siteId, (await this.repo.getLive(siteId))!.revisionId)).number : null, schemaVersion: target.schemaVersion, model: structuredClone(target.model), contentHash: target.contentHash, authorSub: actor.sub, reviewerSub: actor.sub, approvedHash: target.contentHash, publisherSub: null, publishKey: null, note: `rollback to ${target.number}`, createdAt: now, updatedAt: now, publishedAt: null }));
    try { return await this.doPublish(actor, 'ROLLBACK', site, created, p.publishKey); }
    catch (e) { await this.repo.updateRevision(created.revisionId, created.version, { state: 'DISCARDED' }).catch(() => undefined); throw e; }
  }

  async unpublish(actor: SiteActor, siteId: string): Promise<{ unpublished: boolean; purged: string[]; publicationVersion: number | null }> {
    const site = await this.siteFor(actor, siteId); await this.require(actor, 'UNPUBLISH', site);
    await this.requireProducts(actor, site, await this.liveModel(siteId));
    const live = await this.repo.getLive(siteId);
    if (live) { try { await this.repo.clearLive({ siteId, expectedLiveVersion: live.version }); } catch (e) { if (e instanceof RevisionConflictError) throw new SitesError('VERSION_CONFLICT', 'someone else changed this site; reload and retry'); throw e; } await this.event(siteId, 'UNPUBLISHED', actor.sub, live.revisionId); }
    // Public content goes first (pointer cleared above); the registry step then invalidates caches, sitemap and assets via the purge tags. Existing records and obligations are untouched.
    if (site.publication === 'PUBLISHED') { const res = await this.registry.setPublication(siteId, 'UNPUBLISHED'); return { unpublished: true, purged: res.purged, publicationVersion: res.publicationVersion }; }
    return { unpublished: !!live, purged: [], publicationVersion: null };
  }

  // ───────────── public read (renderer) ─────────────
  /** Allowlisted projection of the LIVE revision, re-evaluated against current entitlements and media consent. Null when the site is not published (the renderer answers its generic not-found). */
  async publicProjection(siteId: string): Promise<PublicProjection | null> {
    const site = await this.registry.getSite(siteId);
    if (!site || site.publication !== 'PUBLISHED') return null;
    const live = await this.repo.getLive(siteId); if (!live) return null;
    const r = await this.repo.getRevision(live.revisionId); if (!r) return null;
    const c = await this.ctx.publishContext(site, r.model);
    return projectPublic(r.model, { siteId, revisionNumber: r.number, publicationVersion: site.publicationVersion }, c);
  }
}
export const newPublishKey = (): string => randomUUID();
