import type { RegistryRepo, SiteRecord } from '../provider-domains/provider-domains-public';
import { SitesError, type MyWebsiteService } from '../provider-sites/provider-sites-public';
import type { LiveSiteReader } from './live-site';
import { buildLinks } from './links-core';
import { buildReport, parseWindow, type QuoteFact, type RequestFact, type Window } from './measurement-core';
import type { FactSource } from './measurement-source';
import type { ViewCounter, ViewRow } from './view-counter';

export interface DiscoveryDeps {
  workspace: Pick<MyWebsiteService, 'actorFor' | 'sitesFor'>;
  registry: Pick<RegistryRepo, 'listBindings'>;
  live: Pick<LiveSiteReader, 'publicProjection'>;
  views: ViewCounter;
  facts: FactSource;
  production: boolean;
  clock?: () => Date;
}

/** Measurement and share links for members of the site. Membership is read fresh by the workspace on every call. */
export class DiscoveryService {
  constructor(private readonly d: DiscoveryDeps) {}
  private window(from: string, to: string): Window {
    const w = parseWindow(from, to, (this.d.clock ?? (() => new Date()))());
    if (!w) throw new SitesError('MODEL_INVALID', 'choose a window of 1 to 92 days (YYYY-MM-DD)', { issues: [{ path: 'from', code: 'BAD_WINDOW' }] });
    return w;
  }
  private async load(site: SiteRecord, w: Window) {
    const [views, facts] = await Promise.all([this.d.views.read(site.siteId, w.from, w.to), this.d.facts.read(site, w)]);
    return { views, ...facts };
  }
  async report(sub: string, siteId: string, from: string, to: string) {
    const { site } = await this.d.workspace.actorFor(sub, siteId);
    const window = this.window(from, to);
    const x = await this.load(site, window);
    return { siteId, ...buildReport({ window, production: this.d.production, renderedViews: x.views, quotes: x.quotes, requests: x.requests }) };
  }
  /** All sites of the organisation that this account may open, summed once, with each site beside the total so they can be reconciled. */
  async organization(sub: string, organizationId: string, from: string, to: string) {
    const window = this.window(from, to);
    const views: ViewRow[] = []; const quotes: QuoteFact[] = []; const requests: RequestFact[] = [];
    const sites: Array<{ siteId: string; slug: string; completions: number; renderedViews: number }> = [];
    for (const s of await this.d.workspace.sitesFor(sub, organizationId)) {
      const { site } = await this.d.workspace.actorFor(sub, s.siteId);
      const x = await this.load(site, window);
      const one = buildReport({ window, production: this.d.production, renderedViews: x.views, quotes: x.quotes, requests: x.requests });
      sites.push({ siteId: s.siteId, slug: s.slug, completions: one.metrics.completions.value, renderedViews: one.metrics.renderedViews.value });
      views.push(...x.views); quotes.push(...x.quotes); requests.push(...x.requests);
    }
    return { organizationId, sites, total: buildReport({ window, production: this.d.production, renderedViews: views, quotes, requests }) };
  }
  async links(sub: string, siteId: string) {
    const { site } = await this.d.workspace.actorFor(sub, siteId);
    const projection = site.publication === 'PUBLISHED' ? await this.d.live.publicProjection(siteId) : null;
    const host = (await this.d.registry.listBindings(siteId)).find((b) => b.isPrimary && b.state === 'ACTIVE' && !b.detachedAt)?.host;
    if (!projection || !host) return { siteId, links: [], reason: projection ? 'NO_ACTIVE_ADDRESS' : 'NOT_PUBLISHED' };
    return { siteId, links: buildLinks(host, projection), reason: null };
  }
}
