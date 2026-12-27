/**
 * Document intelligence settings (W346). Environment names only; no secret. The default is the LOCAL Tesseract engine: documents are read inside this process host
 * (no network call, no external provider), so no applicant document ever leaves the service boundary. FIXTURE is a development and test aid: it is only usable
 * outside production and only when asked for (KX_DOC_INTEL_MODE=fixture, or KX_DOC_INTEL_ALLOW_FIXTURE=true).
 */
export interface DocIntelConfig {
  environment: string;
  /** 'auto' resolves LOCAL first; 'off' removes the local engine (every call answers UNAVAILABLE unless the fenced fixture was asked for). */
  engine: 'auto' | 'off';
  allowFixture: boolean;
  tesseractBin: string;
  pdftoppmBin: string;
  /** Pages read per PDF. */
  maxPages: number;
  timeoutMs: number;
  concurrency: number;
  /** Days the extracted values (encrypted) are kept; afterwards only the non-personal metadata remains. */
  retentionDays: number;
  /** Where processing happens (recorded in provenance for residency evidence). */
  region: string;
}
const int = (v: string | undefined, d: number, min: number, max: number): number => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : d; };
export function docIntelConfig(env: NodeJS.ProcessEnv = process.env): DocIntelConfig {
  const environment = (env.KX_ENV ?? env.NODE_ENV ?? 'dev').toLowerCase();
  const fixtureAsked = env.KX_DOC_INTEL_MODE === 'fixture' || env.KX_DOC_INTEL_ALLOW_FIXTURE === 'true';
  return {
    environment,
    engine: env.KX_DOC_INTEL_ENGINE === 'off' ? 'off' : 'auto',
    allowFixture: fixtureAsked && !/^prod/.test(environment),
    tesseractBin: env.KX_DOC_INTEL_TESSERACT_BIN || 'tesseract',
    pdftoppmBin: env.KX_DOC_INTEL_PDFTOPPM_BIN || 'pdftoppm',
    maxPages: int(env.KX_DOC_INTEL_MAX_PAGES, 3, 1, 10),
    timeoutMs: int(env.KX_DOC_INTEL_TIMEOUT_MS, 60_000, 5_000, 300_000),
    concurrency: int(env.KX_DOC_INTEL_CONCURRENCY, 2, 1, 8),
    retentionDays: int(env.KX_DOC_INTEL_RETENTION_DAYS, 90, 1, 3650),
    region: env.KX_DOC_INTEL_REGION || env.AWS_REGION || env.KX_REGION || 'unspecified',
  };
}
