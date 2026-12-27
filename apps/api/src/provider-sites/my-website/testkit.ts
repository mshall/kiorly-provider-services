import type { SiteRecord } from '../../provider-domains/provider-domains-public';
import { ProviderSitesService, type SitesConfig } from '../provider-sites.service';
import { ProviderDomainsRegistryGateway } from '../registry-gateway';
import type { SiteActor } from '../revision-core';
import type { ProductKey } from '../site-model';
import { buildEngine } from '../testkit';
import { MyWebsiteService } from './my-website.service';
import { CompositeContext, MyWebsiteAccess, ProductBindingRegistry, type MediaConsentPort, type OwnerPort, type ProfilePort, type VerifiedProfile } from './ports';
import { MemoryMyWebsiteStore } from './store.port';
import { SiteGovernanceService } from '../governance/governance.service';
import { StorePractitionerGate } from '../governance/gate';
import { MemoryGovernanceStore } from '../governance/store.port';

/** Synthetic fixtures for the My Website workspace. Fictional providers only. */
export class FixtureOwners implements OwnerPort {
  owners = new Map<string, Set<string>>(); members = new Map<string, Set<string>>();
  addOwner(org: string, sub: string) { (this.owners.get(org) ?? this.owners.set(org, new Set()).get(org)!).add(sub); this.addMember(org, sub); }
  addMember(org: string, sub: string) { (this.members.get(org) ?? this.members.set(org, new Set()).get(org)!).add(sub); }
  removeAll(org: string, sub: string) { this.owners.get(org)?.delete(sub); this.members.get(org)?.delete(sub); }
  async isOwner(sub: string, org: string) { return !!this.owners.get(org)?.has(sub); }
  async isMember(sub: string, org: string) { return !!this.members.get(org)?.has(sub); }
}
export class FixtureProfile implements ProfilePort {
  verified = true; onCall: (() => Promise<void>) | null = null;
  async verifiedProfile(): Promise<VerifiedProfile | null> { if (this.onCall) await this.onCall(); return { verified: this.verified, displayNameI18n: { en: 'Sample Clinic', ar: 'عيادة تجريبية' }, phone: null }; }
}
export class FixtureMedia implements MediaConsentPort { consented = new Set<string>(['media-logo-1']); async consentedMedia(_s: SiteRecord, ids: readonly string[]) { return new Set(ids.filter((i) => this.consented.has(i))); } }

export async function buildWorkspace(o: { clock?: () => Date } = {}) {
  const base = await buildEngine({ clock: o.clock });
  const store = new MemoryMyWebsiteStore(o.clock);
  const owners = new FixtureOwners(); const profile = new FixtureProfile(); const media = new FixtureMedia(); const bindings = new ProductBindingRegistry();
  const entitled = new Map<ProductKey, Set<string>>([['CLINIC', new Set(['clinic.booking', 'clinic.practitioners'])]]);
  const offerings = new Map<ProductKey, string[]>([['CLINIC', ['svc-consult', 'svc-followup']]]);
  for (const p of ['CLINIC', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY', 'NURSING'] as ProductKey[]) bindings.register({ product: p, entitledModules: async () => [...(entitled.get(p) ?? [])], offerings: async () => (offerings.get(p) ?? []).map((ref) => ({ ref, product: p, label: { en: ref, ar: ref } })) });
  const governanceStore = new MemoryGovernanceStore();
  const access = new MyWebsiteAccess(store, owners, governanceStore);
  const ctx = new CompositeContext(bindings, media, profile, new StorePractitionerGate(governanceStore));
  const cfg: SitesConfig = { previewSecrets: ['fixture.preview.v1'], policyFor: async (s) => ({ separationOfDuties: (await store.getSettings(s.siteId)).separationOfDuties }) };
  const engine = new ProviderSitesService(base.repo, new ProviderDomainsRegistryGateway(base.domains, base.registryRepo), ctx, access, cfg, o.clock);
  const svc = new MyWebsiteService({ engine, sites: base.repo, registry: base.registryRepo, store, access, owners, bindings, profile, media, clock: o.clock });
  const governance = new SiteGovernanceService({ store: governanceStore, sites: base.repo, registry: base.registryRepo, publisher: new ProviderDomainsRegistryGateway(base.domains, base.registryRepo), access, owners, bindings, clock: o.clock });
  const as = async (sub: string, siteId: string): Promise<SiteActor> => (await svc.actorFor(sub, siteId)).actor;
  return { ...base, engine, svc, governance, governanceStore, store, owners, profile, media, entitled, offerings, bindings, as };
}
