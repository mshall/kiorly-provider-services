import { ProviderDomainsService, type Actor, type RegistryRepo } from '../provider-domains/provider-domains-public';
import type { RegistryGateway } from './provider-sites.service';

/** The engine acts on the V5-A registry as the platform system (it already checked the tenant actor's role). */
const SYSTEM: Actor = { sub: 'system:provider-sites', organizationIds: [], ops: false, system: true };
export class ProviderDomainsRegistryGateway implements RegistryGateway {
  constructor(private readonly svc: ProviderDomainsService, private readonly repo: RegistryRepo) {}
  getSite(siteId: string) { return this.repo.getSite(siteId); }
  async setPublication(siteId: string, publication: Parameters<RegistryGateway['setPublication']>[1]) { const r = await this.svc.setPublication(SYSTEM, siteId, publication); return { publicationVersion: r.site.publicationVersion, purged: r.purged }; }
  async bumpPublicationVersion(siteId: string, reason: string) { const r = await this.svc.bumpPublicationVersion(SYSTEM, siteId, reason); return { publicationVersion: r.site.publicationVersion, purged: r.purged }; }
}
