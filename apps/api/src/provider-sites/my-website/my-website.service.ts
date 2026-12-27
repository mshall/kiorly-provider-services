import { randomUUID } from 'node:crypto';
import type { RegistryRepo, SiteRecord } from '../../provider-domains/provider-domains-public';
import { ProviderSitesService, SitesError, type AccessPort, type PublishResult } from '../provider-sites.service';
import { SITE_ROLES, type SiteActor, type SiteRole } from '../revision-core';
import { PRODUCTS, validateSiteModel, type Blocker, type Issue, type ProductKey, type PublicProjection, type SiteModel } from '../site-model';
import type { SitesRepo } from '../sites.port';
import { catalog, checkAppearance, templatesFor } from './appearance-catalog';
import { EditError, applyOps } from './edit-ops';
import { COHORTS, LAUNCH_STEPS, LaunchError, currentStep, nextEvents, reportRun, summarizeRuns, type Cohort, type LaunchReport, type LaunchRun, type LaunchStep } from './launch-core';
import type { MediaConsentPort, Offering, OwnerPort, ProductBindingRegistry, ProfilePort } from './ports';
import { LaunchConflictError, cleanRoles, type MyWebsiteStore } from './store.port';

/** Role bundles offered to a small practice. They are suggestions the owner applies, never automatic grants. */
export const ROLE_PRESETS: Readonly<Record<string, readonly SiteRole[]>> = { FRONT_DESK: ['AUTHOR'], MARKETING: ['AUTHOR', 'REVIEWER'], MANAGER: ['AUTHOR', 'REVIEWER', 'PUBLISHER'], ACCOUNTANT: ['BILLING'] };
const GRANTABLE: readonly SiteRole[] = SITE_ROLES.filter((r) => r !== 'OWNER');
const CHANGES_SHOWN = 100;

export interface MyWebsiteDeps {
  engine: ProviderSitesService; sites: SitesRepo; registry: RegistryRepo; store: MyWebsiteStore; access: AccessPort; owners: OwnerPort;
  bindings: Pick<ProductBindingRegistry, 'list'>; profile: ProfilePort; media: MediaConsentPort; clock?: () => Date;
}
type RevView = { revisionId: string; number: number; state: string; kind: string; version: number; authorSub: string; reviewerSub: string | null; baseNumber: number | null; contentHash: string; note: string | null; updatedAt: string; model?: SiteModel };

export type LaunchStepResult = ReturnType<MyWebsiteService['runView']> & { detail?: Record<string, unknown>; preview?: { token: string; expiresAt: string; path: string } };

export class MyWebsiteService {
  private readonly clock: () => Date;
  constructor(private readonly d: MyWebsiteDeps) { this.clock = d.clock ?? (() => new Date()); }
  private now() { return this.clock().toISOString(); }

  // ───────────── access ─────────────
  /** Builds the actor for one request from FRESH membership. Not a member (or no such site) answers the same SITE_NOT_FOUND. */
  async actorFor(sub: string, siteId: string): Promise<{ actor: SiteActor; site: SiteRecord }> {
    const site = await this.d.registry.getSite(siteId);
    const roles = site ? await this.d.access.currentRoles(sub, site) : null;
    if (!site || roles === null) throw new SitesError('SITE_NOT_FOUND', 'site not found');
    return { actor: { sub, organizationIds: [site.organizationId], roles, branchIds: site.branchId ? [site.branchId] : [] }, site };
  }
  /** Sites of an organisation that this account may open (any website role or the owner right). Nothing else about other sites is revealed. */
  async sitesFor(sub: string, organizationId: string) {
    if (!organizationId) return [];
    const out: Array<{ siteId: string; slug: string; branchId: string | null; publication: string; roles: readonly SiteRole[] }> = [];
    for (const s of await this.d.registry.listSitesByOrganization(organizationId)) {
      const roles = await this.d.access.currentRoles(sub, s);
      if (roles !== null) out.push({ siteId: s.siteId, slug: s.slug, branchId: s.branchId, publication: s.publication, roles });
    }
    return out;
  }
  private requireOwner(actor: SiteActor) { if (!actor.roles.includes('OWNER')) throw new SitesError('FORBIDDEN', 'only the site owner may do this', { action: 'MANAGE_ACCESS' }); }
  private view(r: { revisionId: string; number: number; state: string; kind: string; version: number; authorSub: string; reviewerSub: string | null; baseNumber: number | null; contentHash: string; note: string | null; updatedAt: string; model?: SiteModel }, withModel: boolean): RevView {
    const { revisionId, number, state, kind, version, authorSub, reviewerSub, baseNumber, contentHash, note, updatedAt } = r;
    return { revisionId, number, state, kind, version, authorSub, reviewerSub, baseNumber, contentHash, note, updatedAt, ...(withModel ? { model: r.model } : {}) };
  }
  private async publicUrl(siteId: string): Promise<{ url: string | null; domains: Array<{ host: string; origin: string; state: string; isPrimary: boolean }> }> {
    const bs = (await this.d.registry.listBindings(siteId)).filter((b) => !b.detachedAt);
    const best = bs.find((b) => b.isPrimary && b.state === 'ACTIVE') ?? bs.find((b) => b.origin === 'INCLUDED') ?? null;
    return { url: best ? `https://${best.host}` : null, domains: bs.map((b) => ({ host: b.host, origin: b.origin, state: b.state, isPrimary: b.isPrimary })) };
  }

  // ───────────── overview ─────────────
  async overview(actor: SiteActor, siteId: string) {
    const { site } = await this.siteOf(actor, siteId);
    const h = await this.d.engine.history(actor, siteId);
    const open = (await this.d.sites.listRevisions(siteId, 10)).find((r) => ['DRAFT', 'IN_REVIEW', 'APPROVED'].includes(r.state)) ?? null;
    const liveRev = h.live ? await this.d.sites.getRevision(h.live.revisionId) : null;
    let readiness: { ready: boolean; blockers: Blocker[]; issues: Issue[] } | null = null; let changes: Array<{ path: string; change: string }> = [];
    if (open) { readiness = await this.d.engine.readiness(actor, siteId, open.revisionId); changes = await this.d.engine.compare(actor, siteId, open.revisionId); }
    const u = await this.publicUrl(siteId);
    const policy = await this.d.store.getSettings(siteId);
    const wa = liveRev?.model.contact.whatsapp?.replace(/[^0-9]/g, '');
    const lastEvents = await this.d.sites.listEvents(siteId, 5);
    const degraded = u.domains.filter((x) => ['DEGRADED', 'SUSPENDED', 'QUARANTINED'].includes(x.state));
    return {
      site: { siteId: site.siteId, slug: site.slug, publication: site.publication, publicationVersion: site.publicationVersion, entitlement: site.entitlement.state, branchId: site.branchId },
      url: u.url, domains: u.domains,
      publicationState: h.live ? (site.publication === 'PUBLISHED' ? 'LIVE' : site.publication) : site.publication === 'SUSPENDED' ? 'SUSPENDED' : 'NOT_PUBLISHED',
      live: h.live && liveRev ? { revisionNumber: h.live.revisionNumber, publishedAt: h.live.publishedAt, registryApplied: h.live.appliedPublicationVersion !== null } : null,
      lastRelease: h.revisions.find((r) => r.state === 'PUBLISHED' || r.state === 'SUPERSEDED') ? (() => { const r = h.revisions.find((x) => x.publishedAt)!; return { number: r.number, publishedAt: r.publishedAt, publisherSub: r.publisherSub, kind: r.kind }; })() : null,
      draft: open ? { ...this.view(open, false), changeCount: changes.length, changes: changes.slice(0, CHANGES_SHOWN), staleBase: open.baseNumber !== (h.live?.revisionNumber ?? null) } : null,
      readiness,
      health: { registryPending: !!h.live && h.live.appliedPublicationVersion === null, degradedDomains: degraded.map((x) => x.host), suspended: site.publication === 'SUSPENDED', lastEvents: lastEvents.map((e) => ({ event: e.event, at: e.createdAt })) },
      metrics: { available: false, reason: 'No measured visits, bookings or orders source is bound to this workspace yet; figures are never estimated.' },
      shareAssets: u.url ? { url: u.url, qrPayload: u.url, whatsappLink: wa ? `https://wa.me/${wa}` : null } : null,
      capabilities: this.d.engine.capabilities,
      you: { roles: actor.roles }, policy: { separationOfDuties: policy.separationOfDuties, smallPracticeDefault: !policy.separationOfDuties },
    };
  }
  private async siteOf(actor: SiteActor, siteId: string) {
    const site = await this.d.registry.getSite(siteId);
    if (!site || !actor.organizationIds.includes(site.organizationId)) throw new SitesError('SITE_NOT_FOUND', 'site not found');
    return { site };
  }

  // ───────────── editing ─────────────
  async appearance(actor: SiteActor, siteId: string) {
    const { site } = await this.siteOf(actor, siteId);
    const open = await this.openRevision(siteId); const live = (await this.d.engine.history(actor, siteId)).live;
    const model = open?.model ?? (live ? (await this.d.sites.getRevision(live.revisionId))?.model : undefined);
    const enabled = (model?.products ?? []).filter((p) => p.enabled).map((p) => p.product);
    return { ...catalog(), allowedTemplates: templatesFor(enabled).map((t) => t.id), theme: model?.theme ?? null, issues: model ? checkAppearance(model) : [], siteId: site.siteId };
  }
  private async openRevision(siteId: string) { return (await this.d.sites.listRevisions(siteId, 20)).find((r) => ['DRAFT', 'IN_REVIEW', 'APPROVED'].includes(r.state)) ?? null; }

  /** The open draft with its model, or null. */
  async draft(actor: SiteActor, siteId: string) {
    await this.siteOf(actor, siteId); await this.d.engine.history(actor, siteId); // VIEW check
    const r = await this.openRevision(siteId);
    return r ? this.view(r, true) : null;
  }
  /** Opens the draft (from the live revision, or from a preset on first use with verified profile data). Idempotent. */
  async openDraft(actor: SiteActor, siteId: string, product?: ProductKey) {
    const { site } = await this.siteOf(actor, siteId);
    let preset;
    if (product) { if (!PRODUCTS.includes(product)) throw new SitesError('MODEL_INVALID', 'unknown product', { issues: [{ path: 'product', code: 'UNKNOWN_PRODUCT' }] }); preset = await this.presetFor(site, product); }
    return this.view(await this.d.engine.openDraft(actor, siteId, preset ? { preset } : {}), true);
  }
  private async presetFor(site: SiteRecord, product: ProductKey) {
    const prof = await this.d.profile.verifiedProfile(site.organizationId);
    if (!prof?.verified) throw new SitesError('PUBLISH_BLOCKED', 'the provider profile is not verified yet', { blockers: [{ code: 'PROFILE_NOT_VERIFIED', fixLink: 'profile' }] });
    return { product, seed: { displayNameI18n: prof.displayNameI18n, phone: prof.phone } };
  }
  /** Applies typed edit operations to the draft under an optimistic version. Two editors who read the same version cannot both write. */
  async edit(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number; ops: unknown }) {
    await this.siteOf(actor, siteId);
    if (!Number.isInteger(p.expectedVersion)) throw new SitesError('VERSION_CONFLICT', 'expectedVersion is required');
    const cur = await this.d.sites.getRevision(p.revisionId);
    if (!cur || cur.siteId !== siteId) throw new SitesError('REVISION_NOT_FOUND', 'revision not found');
    let next: SiteModel;
    try { next = applyOps(cur.model, p.ops); } catch (e) { if (e instanceof EditError) throw new SitesError('MODEL_INVALID', e.message, { issues: [{ path: e.path ?? 'ops', code: e.code }] }); throw e; }
    const statics = validateSiteModel(next); const appearance = statics.length ? [] : checkAppearance(next);
    if (appearance.length) throw new SitesError('MODEL_INVALID', 'appearance is not from the approved components', { issues: appearance });
    const r = await this.d.engine.saveDraft(actor, siteId, { revisionId: p.revisionId, expectedVersion: p.expectedVersion, model: next });
    return { revision: this.view(r, true), changes: (await this.d.engine.compare(actor, siteId, r.revisionId)).slice(0, CHANGES_SHOWN) };
  }
  async discard(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number }) { await this.siteOf(actor, siteId); return this.view(await this.d.engine.discardDraft(actor, siteId, p), false); }

  // ───────────── review and publish ─────────────
  async submit(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number; note?: string }) { await this.siteOf(actor, siteId); return this.view(await this.d.engine.submitForReview(actor, siteId, p), false); }
  async review(actor: SiteActor, siteId: string, p: { revisionId: string; expectedVersion: number; decision: 'APPROVE' | 'REJECT'; note?: string }) { await this.siteOf(actor, siteId); return this.view(await this.d.engine.review(actor, siteId, p), false); }
  async compare(actor: SiteActor, siteId: string, revisionId: string, against?: number) { await this.siteOf(actor, siteId); return this.d.engine.compare(actor, siteId, revisionId, against); }
  async readiness(actor: SiteActor, siteId: string, revisionId: string) { await this.siteOf(actor, siteId); return this.d.engine.readiness(actor, siteId, revisionId); }
  async publish(actor: SiteActor, siteId: string, p: { revisionId: string; publishKey: string }): Promise<PublishResult> { await this.siteOf(actor, siteId); return this.d.engine.publish(actor, siteId, p); }
  /** Declared, not faked: v1 publishes immediately. */
  async schedule(actor: SiteActor, siteId: string): Promise<never> { await this.siteOf(actor, siteId); throw new SitesError('UNSUPPORTED', this.d.engine.capabilities.scheduledPublish.reason); }
  async history(actor: SiteActor, siteId: string) {
    await this.siteOf(actor, siteId);
    const h = await this.d.engine.history(actor, siteId);
    return { ...h, events: await this.d.sites.listEvents(siteId, 50) };
  }
  async rollback(actor: SiteActor, siteId: string, p: { toNumber: number; publishKey: string }) { await this.siteOf(actor, siteId); return this.d.engine.rollback(actor, siteId, p); }
  async unpublish(actor: SiteActor, siteId: string) { await this.siteOf(actor, siteId); return this.d.engine.unpublish(actor, siteId); }

  // ───────────── preview ─────────────
  /** A preview link for one authorised viewer: the viewer must currently be a member of the site. */
  async issuePreview(actor: SiteActor, siteId: string, p: { revisionId: string; viewerSub?: string; ttlSeconds?: number }) {
    const { site } = await this.siteOf(actor, siteId);
    const viewer = p.viewerSub ?? actor.sub;
    if (viewer !== actor.sub && (await this.d.access.currentRoles(viewer, site)) === null) throw new SitesError('FORBIDDEN', 'the viewer has no access to this site', { action: 'PREVIEW' });
    const t = await this.d.engine.issuePreview(actor, siteId, { revisionId: p.revisionId, viewerSub: viewer, ...(p.ttlSeconds ? { ttlSeconds: p.ttlSeconds } : {}) });
    return { ...t, path: `/preview?t=${t.token}` };
  }
  /** Renderer side. The token is bound to the viewer, and the viewer must STILL be a member now. */
  async previewProjection(sub: string, token: string): Promise<PublicProjection> {
    const proj = await this.d.engine.previewProjection(token, sub);
    const site = await this.d.registry.getSite(proj.siteId);
    if (!site || (await this.d.access.currentRoles(sub, site)) === null) throw new SitesError('PREVIEW_INVALID', 'preview link is not valid');
    return proj;
  }

  // ───────────── access management ─────────────
  async listAccess(actor: SiteActor, siteId: string) {
    await this.siteOf(actor, siteId); await this.d.engine.history(actor, siteId);
    const policy = await this.d.store.getSettings(siteId);
    return { grants: actor.roles.includes('OWNER') ? await this.d.store.listGrants(siteId) : [], policy: { separationOfDuties: policy.separationOfDuties }, presets: ROLE_PRESETS, grantableRoles: GRANTABLE, note: 'Organisation managers are owners of the site automatically. Reading a record never grants a website role.' };
  }
  async grant(actor: SiteActor, siteId: string, p: { sub: string; roles?: string[]; preset?: string; branchIds?: string[] }) {
    const { site } = await this.siteOf(actor, siteId); this.requireOwner(actor);
    const roles = cleanRoles(p.preset ? [...(ROLE_PRESETS[p.preset] ?? [])] : (p.roles ?? [])).filter((r) => GRANTABLE.includes(r));
    if (!p.sub || roles.length === 0) throw new SitesError('MODEL_INVALID', 'a member and at least one grantable role are required', { issues: [{ path: 'roles', code: 'REQUIRED' }] });
    if (!(await this.d.owners.isMember(p.sub, site.organizationId))) throw new SitesError('FORBIDDEN', 'roles can only be granted to members of the organisation', { action: 'MANAGE_ACCESS' });
    const branchIds = roles.includes('BRANCH_MANAGER') ? (p.branchIds ?? []).slice(0, 50) : [];
    if (roles.includes('BRANCH_MANAGER') && (!site.branchId || !branchIds.includes(site.branchId))) throw new SitesError('MODEL_INVALID', 'a branch manager is scoped to a branch site', { issues: [{ path: 'branchIds', code: 'BRANCH_REQUIRED' }] });
    const g = await this.d.store.putGrant({ siteId, sub: p.sub, roles, branchIds, grantedBy: actor.sub });
    await this.d.sites.addEvent({ siteId, event: 'ACCESS_GRANTED', actor: actor.sub, detail: { sub: p.sub, roles } });
    return g;
  }
  async revoke(actor: SiteActor, siteId: string, sub: string) {
    await this.siteOf(actor, siteId); this.requireOwner(actor);
    const removed = await this.d.store.removeGrant(siteId, sub);
    await this.d.sites.addEvent({ siteId, event: 'ACCESS_REVOKED', actor: actor.sub, detail: { sub } });
    return { revoked: removed };
  }
  async setPolicy(actor: SiteActor, siteId: string, p: { separationOfDuties: boolean }) {
    await this.siteOf(actor, siteId); this.requireOwner(actor);
    const s = await this.d.store.putSettings({ siteId, separationOfDuties: p.separationOfDuties === true, updatedBy: actor.sub });
    await this.d.sites.addEvent({ siteId, event: 'POLICY_CHANGED', actor: actor.sub, detail: { separationOfDuties: s.separationOfDuties } });
    return { separationOfDuties: s.separationOfDuties };
  }
  /** Policy lookup for the engine (async policyFor). */
  policyFor = async (site: SiteRecord) => ({ separationOfDuties: (await this.d.store.getSettings(site.siteId)).separationOfDuties });

  // ───────────── offerings ─────────────
  async eligibleOfferings(site: SiteRecord, product: ProductKey): Promise<Offering[]> {
    const b = this.d.bindings.list().find((x) => x.product === product);
    return b ? (await b.offerings(site)).filter((o) => o.product === product) : [];
  }

  /** Eligible offerings of one product for this site, straight from the product binding. Never cached in the draft. */
  async offerings(actor: SiteActor, siteId: string, product: ProductKey) {
    const { site } = await this.siteOf(actor, siteId); await this.d.engine.history(actor, siteId);
    return { offerings: await this.eligibleOfferings(site, product) };
  }

  // ───────────── quick launch ─────────────
  async launchStart(actor: SiteActor, siteId: string, p: { product: ProductKey; cohort?: string }) {
    const { site } = await this.siteOf(actor, siteId);
    if (!(PRODUCTS as readonly string[]).includes(p.product)) throw new SitesError('MODEL_INVALID', 'unknown product', { issues: [{ path: 'product', code: 'UNKNOWN_PRODUCT' }] });
    const cohort = (COHORTS as readonly string[]).includes(p.cohort ?? '') ? (p.cohort as Cohort) : 'STAFF';
    await this.d.engine.history(actor, siteId);
    const startedAt = this.now();
    const run = await this.d.store.insertRun({ siteId, organizationId: site.organizationId, actorSub: actor.sub, product: p.product, cohort, state: 'IN_PROGRESS', startedAt, finishedAt: null, events: [{ at: startedAt, step: 'PRESET', kind: 'ENTER' }] });
    return this.runView(run);
  }
  runView(run: LaunchRun) { return { run: { runId: run.runId, siteId: run.siteId, product: run.product, cohort: run.cohort, state: run.state, startedAt: run.startedAt, finishedAt: run.finishedAt }, currentStep: currentStep(run), steps: LAUNCH_STEPS, report: reportRun(run, this.now()) }; }
  private async loadRun(actor: SiteActor, siteId: string, runId: string): Promise<LaunchRun> {
    await this.siteOf(actor, siteId);
    const r = await this.d.store.getRun(runId);
    if (!r || r.siteId !== siteId) throw new SitesError('SITE_NOT_FOUND', 'launch run not found');
    return r;
  }
  private async record(run: LaunchRun, step: LaunchStep, kind: 'ENTER' | 'COMPLETE' | 'FAIL' | 'ASSIST', extra: Partial<Pick<LaunchRun, 'state' | 'finishedAt'>> = {}, code?: string): Promise<LaunchRun> {
    try {
      const events = nextEvents(run, step, kind, this.now(), code);
      // entering the next step is stamped right after a completion so active time is attributed to the step being worked on
      const withEnter = kind === 'COMPLETE' && LAUNCH_STEPS.indexOf(step) < LAUNCH_STEPS.length - 1 && !extra.state ? [...events, { at: this.now(), step: LAUNCH_STEPS[LAUNCH_STEPS.indexOf(step) + 1], kind: 'ENTER' as const }] : events;
      return await this.d.store.updateRun(run.runId, run.version, { events: withEnter, ...extra });
    } catch (e) {
      if (e instanceof LaunchError) throw new SitesError('BAD_STATE', e.message, { code: e.code });
      if (e instanceof LaunchConflictError) throw new SitesError('VERSION_CONFLICT', 'launch run changed; reload and retry');
      throw e;
    }
  }
  /** Runs one step. A failure is recorded against the step (with a short code) and re-thrown with the exact blockers and fix links. */
  async launchStep(actor: SiteActor, siteId: string, runId: string, p: { step: string; input?: Record<string, unknown> }): Promise<LaunchStepResult> {
    let run = await this.loadRun(actor, siteId, runId);
    const step = p.step as LaunchStep;
    if (!LAUNCH_STEPS.includes(step)) throw new SitesError('BAD_STATE', 'unknown step');
    if (run.state !== 'IN_PROGRESS') throw new SitesError('BAD_STATE', 'launch run is closed');
    if (currentStep(run) !== step) throw new SitesError('BAD_STATE', `current step is ${currentStep(run)}`, { current: currentStep(run) });
    const { site } = await this.siteOf(actor, siteId);
    const input = p.input ?? {};
    let detail: Record<string, unknown> = {}; let closing: Partial<Pick<LaunchRun, 'state' | 'finishedAt'>> = {};
    try {
      switch (step) {
        case 'PRESET': {
          const d = await this.d.engine.openDraft(actor, siteId, { preset: await this.presetFor(site, run.product as ProductKey) });
          detail = { revisionId: d.revisionId, version: d.version }; break;
        }
        case 'BRAND': {
          const d = await this.mustDraft(siteId);
          const ops: unknown[] = [{ op: 'setTheme', ...pick(input, ['templateId', 'paletteId', 'fontPairId', 'radius']) }];
          const r = await this.edit(actor, siteId, { revisionId: d.revisionId, expectedVersion: d.version, ops });
          detail = { version: r.revision.version, theme: r.revision.model?.theme.templateId }; break;
        }
        case 'OFFERINGS': {
          const refs = Array.isArray(input.refs) ? (input.refs as unknown[]).filter((x): x is string => typeof x === 'string') : [];
          const eligible = new Set((await this.eligibleOfferings(site, run.product as ProductKey)).map((o) => o.ref));
          if (refs.length === 0) throw new SitesError('PUBLISH_BLOCKED', 'select at least one offering', { blockers: [{ code: eligible.size ? 'OFFERINGS_REQUIRED' : 'NO_ELIGIBLE_OFFERINGS', fixLink: `my-website/products/${run.product.toLowerCase()}` }] });
          const bad = refs.filter((r) => !eligible.has(r));
          if (bad.length) throw new SitesError('PUBLISH_BLOCKED', 'some offerings are not eligible for public display', { blockers: bad.map((r) => ({ code: 'OFFERING_NOT_ELIGIBLE', path: r, fixLink: `my-website/products/${run.product.toLowerCase()}` })) });
          const d = await this.mustDraft(siteId);
          const ops = await this.offeringSectionOps(site, d.model!, run.product as ProductKey, [...new Set(refs)]);
          const r = await this.edit(actor, siteId, { revisionId: d.revisionId, expectedVersion: d.version, ops });
          detail = { version: r.revision.version, count: new Set(refs).size }; break;
        }
        case 'URL': {
          const u = await this.publicUrl(siteId); const inc = u.domains.find((x) => x.origin === 'INCLUDED');
          if (!inc || inc.state !== 'ACTIVE') throw new SitesError('PUBLISH_BLOCKED', 'the included web address is not ready', { blockers: [{ code: 'INCLUDED_URL_NOT_READY', fixLink: 'website-domains' }] });
          if (input.confirm !== true) throw new SitesError('BAD_STATE', 'confirm the web address to continue', { url: `https://${inc.host}` });
          detail = { url: `https://${inc.host}` }; break;
        }
        case 'PREVIEW_PUBLISH': {
          const d = await this.mustDraft(siteId);
          const ready = await this.d.engine.readiness(actor, siteId, d.revisionId);
          if (!ready.ready) throw new SitesError('PUBLISH_BLOCKED', 'fix these before publishing', { blockers: ready.blockers, issues: ready.issues });
          const prev = await this.d.engine.issuePreview(actor, siteId, { revisionId: d.revisionId, viewerSub: actor.sub });
          if (input.publish !== true) { // preview shown; the step stays open until the owner presses publish
            return { ...this.runView(run), preview: { ...prev, path: `/preview?t=${prev.token}` } };
          }
          const key = typeof input.publishKey === 'string' && input.publishKey.length >= 8 ? input.publishKey : randomUUID();
          const res = await this.d.engine.publish(actor, siteId, { revisionId: d.revisionId, publishKey: key });
          detail = { published: true, revisionNumber: res.revision.number, registryApplied: res.registryApplied };
          closing = { state: 'PUBLISHED', finishedAt: this.now() }; break;
        }
      }
    } catch (e) {
      const code = e instanceof SitesError ? (Array.isArray((e.detail as { blockers?: Array<{ code: string }> } | undefined)?.blockers) ? (e.detail as { blockers: Array<{ code: string }> }).blockers[0]?.code ?? e.code : e.code) : 'ERROR';
      if (!(e instanceof SitesError && e.code === 'BAD_STATE')) run = await this.record(run, step, 'FAIL', {}, code).catch(() => run);
      throw e;
    }
    run = await this.record(run, step, 'COMPLETE', closing);
    return { ...this.runView(run), detail };
  }
  /**
   * Services, practitioners and branches go to their own home sections, which is what `/{product}`, `/doctors` and `/branches` are composed from. What another product of the
   * site selected stays; an emptied section is removed, because a list section may not be empty.
   */
  private async offeringSectionOps(site: SiteRecord, model: SiteModel, product: ProductKey, chosen: readonly string[]): Promise<unknown[]> {
    const mine = new Map((await this.eligibleOfferings(site, product)).map((o) => [o.ref, o.kind ?? 'SERVICE']));
    const others = new Set<string>();
    for (const p of model.products) if (p.product !== product) for (const o of await this.eligibleOfferings(site, p.product)) others.add(o.ref);
    const home = model.pages.find((x) => x.slug === '') ?? model.pages[0]!;
    return ([['SERVICE', 'SERVICES', 'sc-services'], ['PRACTITIONER', 'TEAM', 'sc-team'], ['BRANCH', 'BRANCHES', 'sc-branches']] as const).flatMap(([kind, type, sectionId]): unknown[] => {
      const cur = home.sections.find((s) => s.type === type);
      const refs = [...new Set([...(cur?.refs ?? []).filter((r) => others.has(r)), ...chosen.filter((r) => mine.get(r) === kind)])];
      if (refs.length) return [{ op: 'upsertSection', pageId: home.pageId, section: { ...(cur ?? { sectionId, type }), refs } }];
      return cur ? [{ op: 'removeSection', pageId: home.pageId, sectionId: cur.sectionId }] : [];
    });
  }
  private async mustDraft(siteId: string) {
    const r = await this.openRevision(siteId);
    if (!r) throw new SitesError('NO_OPEN_DRAFT', 'no open draft');
    return r;
  }
  async launchAssist(actor: SiteActor, siteId: string, runId: string, note?: string) {
    const run = await this.loadRun(actor, siteId, runId); const step = currentStep(run);
    if (!step) throw new SitesError('BAD_STATE', 'launch run is complete');
    return this.runView(await this.record(run, step, 'ASSIST', {}, note?.slice(0, 60) || 'help'));
  }
  async launchAbandon(actor: SiteActor, siteId: string, runId: string) {
    const run = await this.loadRun(actor, siteId, runId);
    if (run.state !== 'IN_PROGRESS') return this.runView(run);
    try { return this.runView(await this.d.store.updateRun(run.runId, run.version, { state: 'ABANDONED', finishedAt: this.now() })); } catch (e) { if (e instanceof LaunchConflictError) throw new SitesError('VERSION_CONFLICT', 'launch run changed; reload and retry'); throw e; }
  }
  async launchRuns(actor: SiteActor, siteId: string): Promise<{ runs: LaunchReport[]; summary: ReturnType<typeof summarizeRuns> }> {
    await this.siteOf(actor, siteId); await this.d.engine.history(actor, siteId);
    const reports = (await this.d.store.listRuns(siteId, 50)).map((r) => reportRun(r, this.now()));
    return { runs: reports, summary: summarizeRuns(reports) };
  }
  async launchGet(actor: SiteActor, siteId: string, runId: string) { return this.runView(await this.loadRun(actor, siteId, runId)); }
}
const pick = (o: Record<string, unknown>, keys: string[]): Record<string, unknown> => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
