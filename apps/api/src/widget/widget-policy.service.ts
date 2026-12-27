import { widgetEmbedHost } from '@kiorly/platform/common/hosts';
import { DEFAULT_MARKET } from '@kiorly/platform/market/market-core-public';
import { Injectable, Inject } from '@nestjs/common';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

export interface WidgetPolicy {
  maxOriginsPerOrg: number; allowLocalhostOrigins: boolean; sessionTokenTtlSeconds: number; maxActiveHoldsPerPhone: number; maxActiveHoldsPerIpHash: number; embedHost: string; sdkCacheSeconds: number;
}

/** PROPOSED_DEFAULT of WIDGET_POLICY (contracts growth-config schema; identical to `growth-defaults.ts`, asserted by widget-policy.unit.spec.ts). */
export const WIDGET_POLICY_DEFAULT: WidgetPolicy = {
  maxOriginsPerOrg: 10, allowLocalhostOrigins: false, sessionTokenTtlSeconds: 900, maxActiveHoldsPerPhone: 3, maxActiveHoldsPerIpHash: 5, embedHost: widgetEmbedHost(), sdkCacheSeconds: 31536000,
};

/**
 * WIDGET_POLICY from the versioned growth config. Read straight from `GrowthConfigVersion` (the ACTIVE row of the market, else the global one, else the proposed default):
 * the widget module must not import the growth barrel because booking, patient and growth form a load-order cycle (see growth/growth-ports.ts). Maker-checker, effective dates
 * and rollback stay with GrowthConfigService (package B/K); this service only reads the result. Cached for 30 s.
 */
@Injectable()
export class WidgetPolicyService {
  private cache?: { at: number; value: WidgetPolicy; used?: { scope: string; scopeId: string; versionId: string; version: number } };
  /** Propagation monitor (GRW-P1-K): the widget host reports which WIDGET_POLICY version it serves. */
  private readonly readers: ServiceHandles['configReaders'];
  constructor(private readonly prisma: PrismaService, @Inject(SVC.growthOwner) private readonly growthOwner: ServiceHandles['growthOwner'], @Inject(SVC.configReaders) readers: ServiceHandles['configReaders']) { this.readers = readers; }
  private async report(u?: { scope: string; scopeId: string; versionId: string; version: number }) { if (u) await this.readers.record('widget-host', { kind: 'WIDGET_POLICY', ...u }); }
  async get(): Promise<WidgetPolicy> {
    if (this.cache && Date.now() - this.cache.at < 30_000) { await this.report(this.cache.used); return this.cache.value; }
    const now = new Date();
    let value = WIDGET_POLICY_DEFAULT;
    let used: { scope: string; scopeId: string; versionId: string; version: number } | undefined;
    const ans = await this.growthOwner.widgetPolicy({ market: DEFAULT_MARKET });
    if (ans) { value = { ...WIDGET_POLICY_DEFAULT, ...(ans.policy as Partial<WidgetPolicy>) }; used = { scope: ans.scope, scopeId: ans.scopeId, versionId: ans.versionId, version: ans.version }; }
    this.cache = { at: now.getTime(), value, used };
    await this.report(used);
    return value;
  }
  invalidate() { this.cache = undefined; }
}
