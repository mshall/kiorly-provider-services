/**
 * Deployment environment name (KIORLY_ENV). Fail-safe: a production-like value means production-like.
 */
const PRODUCTION_LIKE = ['prod', 'pilot'];
const norm = (v: string | undefined) => String(v ?? '').toLowerCase();

export function isProductionLikeEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return PRODUCTION_LIKE.includes(norm(env.KIORLY_ENV));
}
