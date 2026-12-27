/** Per-window ceilings of anonymous journey traffic. Env overrides let tests and ops tune them without a deploy. */
const lim = (env: NodeJS.ProcessEnv, name: string, def: number) => { const n = Number(env[name]); return Number.isFinite(n) && n > 0 ? n : def; };
export const journeyLimits = (env: NodeJS.ProcessEnv = process.env) => ({
  sessionPerMinIp: lim(env, 'PSJ_RATE_SESSION_PER_MIN', 10),
  readPerMinIp: lim(env, 'PSJ_RATE_READ_PER_MIN', 60),
  quotePerMinIp: lim(env, 'PSJ_RATE_QUOTE_PER_MIN', 20),
  requestPerMinIp: lim(env, 'PSJ_RATE_REQUEST_PER_MIN', 5),
  statusPerMinIp: lim(env, 'PSJ_RATE_STATUS_PER_MIN', 60),
  cancelPerMinIp: lim(env, 'PSJ_RATE_CANCEL_PER_MIN', 10),
  readPerMinSite: lim(env, 'PSJ_RATE_READ_SITE_PER_MIN', 600),
  quotePerMinSite: lim(env, 'PSJ_RATE_QUOTE_SITE_PER_MIN', 200),
  requestPerMinSite: lim(env, 'PSJ_RATE_REQUEST_SITE_PER_MIN', 60),
  requestPerHourSession: lim(env, 'PSJ_RATE_REQUEST_SESSION_PER_HOUR', 5),
  requestPerDayPhone: lim(env, 'PSJ_RATE_REQUEST_PHONE_PER_DAY', 6),
});
export type JourneyLimits = ReturnType<typeof journeyLimits>;
