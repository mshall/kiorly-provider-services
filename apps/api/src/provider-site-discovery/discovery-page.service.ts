import type { ProviderDomainsService, RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSitePageService, type BindingsReader, type PageAnswer } from '../provider-site-page/provider-site-page.service';
import type { LiveSiteReader } from './live-site';
import { isPatientPath, patientTarget } from './site-routes-core';
import type { ViewCounter } from './view-counter';

type Headers = Record<string, string | string[] | undefined>;
type SeoConfig = ConstructorParameters<typeof ProviderSitePageService>[4];

/** The V5-R page read over the composed site, plus the trusted patient handoff and the origin render counter. */
export class DiscoveryPageService extends ProviderSitePageService {
  constructor(
    private readonly resolver: ProviderDomainsService, private readonly registry: RegistryRepo, private readonly live: LiveSiteReader, bindings: BindingsReader, cfg: SeoConfig,
    private readonly views: ViewCounter, private readonly patientUrl: string | null = patientTarget(process.env.PROVIDER_SITE_PATIENT_URL), private readonly clock: () => Date = () => new Date(),
  ) { super(resolver, registry, live, bindings, cfg); }

  override async page(headers: Headers, path: string, query: Record<string, string | string[] | undefined>): Promise<PageAnswer> {
    const d = await super.page(headers, path, query);
    if (d.kind === 'NOT_FOUND' && d.reason === 'PAGE_NOT_PUBLISHED' && this.patientUrl && isPatientPath(path)) return this.handoff(headers, d);
    if (d.kind === 'RENDER') await this.count(headers, d.siteId).catch(() => undefined); // measurement never breaks a page
    return d;
  }

  private async handoff(headers: Headers, fallback: PageAnswer): Promise<PageAnswer> {
    const r = await this.resolver.resolve(headers);
    if (r.kind !== 'SERVE' || !(await this.live.publicProjection(r.siteId))?.portalHandoff.enabled) return fallback;
    return { kind: 'REDIRECT', status: 302, location: this.patientUrl!, reason: 'PATIENT_HANDOFF', headers: { location: this.patientUrl!, 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' } };
  }

  private async count(headers: Headers, siteId: string): Promise<void> {
    const r = await this.resolver.resolve(headers);
    if (r.kind !== 'SERVE' || r.siteId !== siteId) return;
    const host = (await this.registry.listBindings(siteId)).find((b) => b.host === r.host);
    await this.views.add(siteId, this.clock().toISOString().slice(0, 10), host?.origin === 'INCLUDED' ? 'DIRECT_SUBDOMAIN' : 'DIRECT_CUSTOM_DOMAIN');
  }
}
