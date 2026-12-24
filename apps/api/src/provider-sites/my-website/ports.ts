import type { SiteRecord } from '../../provider-domains/provider-domains-public';
import type { AccessPort, ContextPort } from '../provider-sites.service';
import { SITE_ROLES, type SiteRole } from '../revision-core';
import { mediaOf, type I18nText, type ProductKey, type PublishContext, type SiteModel } from '../site-model';
import { checkAppearance } from './appearance-catalog';
import type { MyWebsiteStore } from './store.port';
import { denyPractitioners, type PractitionerGate } from '../governance/gate';
import { effectiveProducts } from '../governance/rules-core';
import type { GovernanceStore } from '../governance/store.port';

export const MyWebsiteStoreToken = Symbol('MY_WEBSITE_STORE');
export const MediaConsentToken = Symbol('MY_WEBSITE_MEDIA_CONSENT');
export const ProfileToken = Symbol('MY_WEBSITE_PROFILE');
export const OwnerToken = Symbol('MY_WEBSITE_OWNER');

/** Product lanes call `register` once at module init (`onModuleInit`) with their binding. Until they do, their modules are simply not entitled. */
export class ProductBindingRegistry {
  private readonly all: ProductBinding[] = [];
  register(b: ProductBinding): void { const i = this.all.findIndex((x) => x.product === b.product); if (i >= 0) this.all[i] = b; else this.all.push(b); }
  list(): readonly ProductBinding[] { return this.all; }
}
/** Which page section a chosen offering belongs to. Absent = SERVICE. */
export type OfferingKind = 'SERVICE' | 'PRACTITIONER' | 'BRANCH';
export interface Offering { ref: string; product: ProductKey; label: I18nText; kind?: OfferingKind }
/**
 * What a product lane (V6-E..L) binds to make its modules publishable: which modules this organisation is entitled to RIGHT NOW (server-side truth, never the stored model)
 * and which offerings are eligible for public display. Without a binding a product has no entitled module, so nothing of it can publish: the safe default.
 */
export interface ProductBinding { product: ProductKey; entitledModules(site: SiteRecord): Promise<readonly string[]>; offerings(site: SiteRecord): Promise<Offering[]> }
/** Rights and consent for media. The owner of the media store implements this; the default consents to nothing. */
export interface MediaConsentPort { consentedMedia(site: SiteRecord, mediaIds: readonly string[]): Promise<ReadonlySet<string>> }
export interface VerifiedProfile { verified: boolean; displayNameI18n: I18nText; phone: string | null }
export interface ProfilePort { verifiedProfile(organizationId: string): Promise<VerifiedProfile | null> }
/** Organisation-level management right (the platform's MANAGE_STAFF). Holders are OWNER of the site: the small-practice default, and nobody can be locked out of their own site. */
export interface OwnerPort { isOwner(sub: string, organizationId: string): Promise<boolean>; /** Can this account see the organisation at all? Role grants go only to such accounts. */ isMember(sub: string, organizationId: string): Promise<boolean> }

export const denyMedia: MediaConsentPort = { consentedMedia: async () => new Set() };
/**
 * Each product lane owns the publication rights of its own media and registers ONE port here (`add`) at module init. An id is consented when any registered port consents to it
 * (each port only knows its own store, so another lane's id is simply not returned). With no port registered nothing is consented: the safe default of `denyMedia`.
 */
export class MediaConsentRegistry implements MediaConsentPort {
  private readonly ports: MediaConsentPort[] = [];
  add(p: MediaConsentPort): void { if (!this.ports.includes(p)) this.ports.push(p); }
  async consentedMedia(site: SiteRecord, mediaIds: readonly string[]): Promise<ReadonlySet<string>> {
    const out = new Set<string>();
    for (const p of this.ports) for (const id of await p.consentedMedia(site, mediaIds)) out.add(id);
    return out;
  }
}
export const denyProfile: ProfilePort = { verifiedProfile: async () => null };

/** Roles of a member, read fresh from the owner right and the grant table. null = not a member at all (revoked). */
export class MyWebsiteAccess implements AccessPort {
  constructor(private readonly store: MyWebsiteStore, private readonly owners: OwnerPort, private readonly governance?: Pick<GovernanceStore, 'listRights'>) {}
  async publishableProducts(sub: string, site: SiteRecord): Promise<ReadonlySet<ProductKey> | null> {
    if (!this.governance || (await this.owners.isOwner(sub, site.organizationId))) return null;
    return effectiveProducts(await this.governance.listRights(site.organizationId), sub, site);
  }
  async currentRoles(sub: string, site: SiteRecord): Promise<readonly SiteRole[] | null> {
    if (await this.owners.isOwner(sub, site.organizationId)) return [...SITE_ROLES];
    const g = await this.store.getGrant(site.siteId, sub);
    if (!g || g.roles.length === 0) return null;
    // A branch manager only counts for the branch(es) on the grant; on an organisation-wide site the role is simply not applicable.
    return g.roles.filter((r) => r !== 'BRANCH_MANAGER' || (!!site.branchId && g.branchIds.includes(site.branchId)));
  }
}

/** Server-side truth for the engine's publish checks, assembled from the platform and the bound product lanes. */
export class CompositeContext implements ContextPort {
  constructor(private readonly bindings: Pick<ProductBindingRegistry, 'list'>, private readonly media: MediaConsentPort, private readonly profile: ProfilePort, private readonly practitioners: PractitionerGate = denyPractitioners) {}
  /** V6 B15: which refs of the model are practitioners, and which of them are approved for this organisation or branch. */
  private async affiliations(site: SiteRecord, model: SiteModel): Promise<Pick<PublishContext, 'approvedPractitioners' | 'practitionerRefs'>> {
    const sections = model.pages.flatMap((p) => p.sections).filter((s) => s.refs?.length);
    if (!sections.length) return {};
    const known = new Set<string>();
    if (sections.some((s) => s.type !== 'TEAM')) {
      const products = new Set(model.products.filter((p) => p.enabled).map((p) => p.product));
      for (const b of this.bindings.list()) if (products.has(b.product)) for (const o of await b.offerings(site)) if (o.kind === 'PRACTITIONER') known.add(o.ref);
    }
    const asked = sections.flatMap((s) => (s.refs ?? []).filter((r) => s.type === 'TEAM' || known.has(r)));
    return { practitionerRefs: known, approvedPractitioners: await this.practitioners.approved(site, [...new Set(asked)]) };
  }
  async offeringLabels(site: SiteRecord, model: SiteModel): Promise<Offering[]> {
    const shown = new Set(model.products.filter((p) => p.enabled && p.visibility === 'PUBLIC').map((p) => p.product));
    const out: Offering[] = [];
    for (const b of this.bindings.list()) if (shown.has(b.product)) out.push(...(await b.offerings(site)).filter((o) => o.product === b.product));
    return out;
  }
  async publishContext(site: SiteRecord, model: SiteModel): Promise<PublishContext> {
    const lapsed = site.entitlement.state === 'LAPSED';
    const entitled = new Set<string>();
    if (!lapsed) {
      entitled.add('platform.portal_handoff');
      for (const b of this.bindings.list()) for (const m of await b.entitledModules(site)) entitled.add(m);
    }
    const ids = [...new Set(mediaOf(model).map((x) => x.media.mediaId))];
    const prerequisites: PublishContext['prerequisites'][number][] = [];
    if (lapsed) prerequisites.push({ code: 'SITE_ENTITLEMENT_LAPSED', fixLink: 'billing' });
    const prof = await this.profile.verifiedProfile(site.organizationId);
    if (!prof?.verified) prerequisites.push({ code: 'PROFILE_NOT_VERIFIED', fixLink: 'profile' });
    for (const i of checkAppearance(model)) prerequisites.push({ code: i.code, fixLink: 'my-website/appearance' });
    return { entitledModules: entitled, consentedMedia: ids.length ? await this.media.consentedMedia(site, ids) : new Set(), prerequisites, ...(await this.affiliations(site, model)) };
  }
}
