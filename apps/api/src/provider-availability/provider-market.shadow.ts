/**
 * D-AR PMA (AH-C3 slice 2, M4): shadow compare between the legacy answer and the provider-policy answer.
 *
 * The metric name is `pma_shadow_divergence_total` (spec 7.5 / 11 M4). The counter is PHI-free: mode, operation class,
 * market and reason codes only, never provider or patient identifiers. It is exposed read-only on /health/service as
 * `pmaShadow` (the same way the flag snapshot consumer exposes its shadow stats).
 */
export const PMA_SHADOW_DIVERGENCE_METRIC = 'pma_shadow_divergence_total' as const;

export interface PmaShadowEntry {
  legacyAllowed: boolean;
  pmaAllowed: boolean;
  mode: string;
  operationClass: string;
  market: string;
  result: string;
  reasonCodes: readonly string[];
  flagEnabled: boolean;
}

export interface PmaShadowView {
  metric: typeof PMA_SHADOW_DIVERGENCE_METRIC;
  pma_shadow_divergence_total: number;
  compared: number;
  agreed: number;
  diverged: number;
  errors: number;
  divergencesByReason: Record<string, number>;
}

const MAX_REASONS = 20;

export class PmaShadowStats {
  private compared = 0;
  private agreed = 0;
  private diverged = 0;
  private errors = 0;
  private readonly byReason = new Map<string, number>();

  record(entry: PmaShadowEntry): void {
    try {
      this.compared++;
      if (entry.legacyAllowed === entry.pmaAllowed) { this.agreed++; return; }
      this.diverged++;
      const code = entry.reasonCodes.length ? entry.reasonCodes.join('+') : 'NO_REASON';
      if (this.byReason.size < MAX_REASONS || this.byReason.has(code)) this.byReason.set(code, (this.byReason.get(code) ?? 0) + 1);
    } catch { this.errors++; }
  }

  error(): void { this.errors++; }

  view(): PmaShadowView {
    return {
      metric: PMA_SHADOW_DIVERGENCE_METRIC,
      pma_shadow_divergence_total: this.diverged,
      compared: this.compared,
      agreed: this.agreed,
      diverged: this.diverged,
      errors: this.errors,
      divergencesByReason: Object.fromEntries([...this.byReason.entries()].sort(([a], [b]) => a.localeCompare(b))),
    };
  }

  reset(): void { this.compared = 0; this.agreed = 0; this.diverged = 0; this.errors = 0; this.byReason.clear(); }
}

export const pmaShadowStats = new PmaShadowStats();

/** Records one comparison and logs a divergence line carrying the metric name. `log` must not include identifiers beyond market/mode/class. */
export function recordPmaShadow(entry: PmaShadowEntry, log: (message: string) => void = () => undefined, stats: PmaShadowStats = pmaShadowStats): PmaShadowStats {
  stats.record(entry);
  if (entry.legacyAllowed !== entry.pmaAllowed) {
    log(`pma_shadow_divergence_total=1 mode=${entry.mode} class=${entry.operationClass} market=${entry.market} legacy=${entry.legacyAllowed ? 'allow' : 'deny'} pma=${entry.pmaAllowed ? 'allow' : 'deny'} result=${entry.result} reasons=${entry.reasonCodes.join(',') || 'none'} flag=${entry.flagEnabled ? 'on' : 'off'}`);
  }
  return stats;
}

/** Test-only reset of the process-wide counter. */
export const resetPmaShadowStats = (): void => pmaShadowStats.reset();
