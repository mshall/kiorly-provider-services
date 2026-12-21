import type { MediaConsentPort } from '../provider-sites/provider-sites-public';
import { mediaDecision, withdrawalPlan, type ConsentKind, type MediaAsset, type MediaKind, type MediaReason } from './dental-site-core';
import { DentalStoreConflict, type DentalSiteStore, type MediaPurgePort } from './dental-site.ports';

export class MediaError extends Error { constructor(readonly code: 'ASSET_NOT_FOUND' | 'ASSET_EXISTS' | 'CONFLICT' | 'SUBJECT_REQUIRED' | 'RIGHT_INVALID', message: string) { super(message); } }

/**
 * Publication rights for dental images (before/after, team photos, rooms). A right is a SEPARATE, explicit record: "treatment consent" never counts, and a replaced file or a withdrawn right
 * removes the image from every public surface at the next read (the engine re-checks consent at publish, rollback and render) and queues the removal of every derivative and cache entry.
 * Callers (practice staff and the patient portal) are authorised by their own layer; these methods only enforce the rights logic.
 */
export class DentalMediaService {
  constructor(private readonly store: DentalSiteStore, private readonly purger: MediaPurgePort, private readonly now: () => Date, private readonly newId: (p: string) => string) {}

  async register(i: { organizationId: string; assetId: string; branchId?: string | null; kind: MediaKind; subjectRef?: string | null; contentHash: string; derivatives?: MediaAsset['derivatives'] }): Promise<MediaAsset> {
    if (i.kind !== 'FACILITY' && !i.subjectRef) throw new MediaError('SUBJECT_REQUIRED', 'Images of people name the person they show');
    if (await this.store.getAsset(i.organizationId, i.assetId)) throw new MediaError('ASSET_EXISTS', 'Asset already registered');
    const a: MediaAsset = { assetId: i.assetId, organizationId: i.organizationId, branchId: i.branchId ?? null, kind: i.kind, subjectRef: i.subjectRef ?? null, contentHash: i.contentHash, reviewState: 'PENDING', reviewedHash: null, reviewedBy: null, reviewedAt: null, rights: { consentKind: 'NONE', consentId: null, grantedAt: null, expiresAt: null, withdrawnAt: null }, derivatives: i.derivatives ?? [], version: 1 };
    await this.store.putAsset(a); return a;
  }
  private async mutate(organizationId: string, assetId: string, f: (a: MediaAsset) => Partial<Pick<MediaAsset, 'reviewState' | 'reviewedHash' | 'reviewedBy' | 'reviewedAt' | 'rights' | 'derivatives' | 'contentHash'>>): Promise<MediaAsset> {
    for (let k = 0; k < 4; k++) {
      const a = await this.store.getAsset(organizationId, assetId); if (!a) throw new MediaError('ASSET_NOT_FOUND', 'Unknown asset');
      try { return await this.store.updateAsset(organizationId, assetId, a.version, f(a)); } catch (e) { if (!(e instanceof DentalStoreConflict)) throw e; }
    }
    throw new MediaError('CONFLICT', 'The asset changed; try again');
  }
  /** Records a consent. Only `MEDIA_PUBLICATION` ever counts for publishing; a `TREATMENT` consent is stored for the record and is rejected by the decision. */
  recordConsent(i: { organizationId: string; assetId: string; kind: ConsentKind; consentId: string; grantedAt?: string; expiresAt?: string | null }): Promise<MediaAsset> {
    if (!i.consentId) throw new MediaError('RIGHT_INVALID', 'A consent record id is required');
    return this.mutate(i.organizationId, i.assetId, (a) => ({ rights: { consentKind: i.kind, consentId: i.consentId, grantedAt: i.grantedAt ?? this.now().toISOString(), expiresAt: i.expiresAt ?? null, withdrawnAt: a.rights.withdrawnAt } }));
  }
  review(i: { organizationId: string; assetId: string; decision: 'APPROVE' | 'REJECT'; reviewerSub: string }): Promise<MediaAsset> {
    return this.mutate(i.organizationId, i.assetId, (a) => i.decision === 'APPROVE'
      ? { reviewState: 'APPROVED', reviewedHash: a.contentHash, reviewedBy: i.reviewerSub, reviewedAt: this.now().toISOString() }
      : { reviewState: 'REJECTED', reviewedHash: null, reviewedBy: i.reviewerSub, reviewedAt: this.now().toISOString() });
  }
  /** A replaced file is a different image: the earlier approval no longer covers it (REVIEW_STALE) until it is reviewed again. */
  replaceContent(i: { organizationId: string; assetId: string; contentHash: string; derivatives?: MediaAsset['derivatives'] }): Promise<MediaAsset> {
    return this.mutate(i.organizationId, i.assetId, () => ({ contentHash: i.contentHash, ...(i.derivatives ? { derivatives: i.derivatives } : {}) }));
  }
  addDerivative(organizationId: string, assetId: string, d: MediaAsset['derivatives'][number]): Promise<MediaAsset> {
    return this.mutate(organizationId, assetId, (a) => ({ derivatives: [...a.derivatives.filter((x) => x.derivativeId !== d.derivativeId), d] }));
  }
  /**
   * Withdrawal is effective immediately (the decision reads `withdrawnAt`), idempotent, and queues ONE purge job covering the asset tag, every derivative and every cache tag.
   * The job completes only when the purge port confirms; until then `reconcilePurges` retries. A second withdrawal changes nothing.
   */
  async withdraw(i: { organizationId: string; assetId: string }): Promise<{ asset: MediaAsset; purgeConfirmed: boolean; alreadyWithdrawn: boolean }> {
    const before = await this.store.getAsset(i.organizationId, i.assetId); if (!before) throw new MediaError('ASSET_NOT_FOUND', 'Unknown asset');
    const was = !!before.rights.withdrawnAt;
    const asset = await this.mutate(i.organizationId, i.assetId, (a) => (a.rights.withdrawnAt ? {} : { rights: { ...a.rights, withdrawnAt: this.now().toISOString() } }));
    const existing = (await this.store.listPurges('PENDING', 500)).find((j) => j.assetId === asset.assetId && j.organizationId === asset.organizationId);
    // A repeat withdrawal with no purge outstanding changes nothing and queues nothing.
    if (was && !existing) return { asset, purgeConfirmed: true, alreadyWithdrawn: true };
    const plan = withdrawalPlan(asset);
    const job = existing ?? { purgeId: this.newId('dp'), assetId: asset.assetId, organizationId: asset.organizationId, tags: plan.tags, derivativeIds: plan.derivativeIds, state: 'PENDING' as const, attempts: 0, createdAt: this.now().toISOString(), doneAt: null };
    if (!existing) await this.store.addPurge(job);
    return { asset, purgeConfirmed: await this.runPurge(job.purgeId, job.tags, job.derivativeIds, job.attempts), alreadyWithdrawn: was };
  }
  private async runPurge(purgeId: string, tags: string[], derivativeIds: string[], attempts: number): Promise<boolean> {
    let ok = false;
    try { ok = (await this.purger.purge(tags, derivativeIds, 'MEDIA_WITHDRAWN')).confirmed; } catch { ok = false; }
    await this.store.updatePurge(purgeId, { attempts: attempts + 1, ...(ok ? { state: 'DONE' as const, doneAt: this.now().toISOString() } : {}) });
    return ok;
  }
  async reconcilePurges(): Promise<{ done: number; pending: number }> {
    let done = 0;
    const jobs = await this.store.listPurges('PENDING', 200);
    for (const j of jobs) if (await this.runPurge(j.purgeId, j.tags, j.derivativeIds, j.attempts)) done++;
    return { done, pending: jobs.length - done };
  }
  decision(a: MediaAsset): { publishable: boolean; reasons: MediaReason[] } { return mediaDecision(a, this.now()); }
}

/**
 * The engine's consent source for dental images: an asset id is consented only while it belongs to THIS site's organisation (and branch) and passes the publication decision right now.
 * Unknown ids, other tenants' ids and ids of other branches simply are not returned.
 */
export class DentalMediaConsentPort implements MediaConsentPort {
  constructor(private readonly store: DentalSiteStore, private readonly now: () => Date) {}
  async consentedMedia(site: { organizationId: string; branchId: string | null }, mediaIds: readonly string[]): Promise<ReadonlySet<string>> {
    const out = new Set<string>();
    if (!mediaIds.length) return out;
    for (const a of await this.store.listAssets(site.organizationId, mediaIds)) {
      if (a.organizationId !== site.organizationId) continue;
      if (site.branchId && a.branchId && a.branchId !== site.branchId) continue;
      if (mediaDecision(a, this.now()).publishable) out.add(a.assetId);
    }
    return out;
  }
}
