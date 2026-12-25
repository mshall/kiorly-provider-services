import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';

/**
 * Graceful shutdown of the provider process (W560). The TEST switch window measured `docker stop` ending in exit 137 after the 30 s grace: nothing handled SIGTERM,
 * so in-flight requests and outbox work were cut. On SIGTERM / SIGINT, in this order:
 *   1. /health/ready answers 503 (a load balancer stops routing), optionally for READINESS_DRAIN_DELAY_MS before the next step (default 0);
 *   2. the HTTP server stops accepting connections and the requests already in flight finish (idle keep-alive connections are closed);
 *   3. outbox batches already running finish, and no new batch starts;
 *   4. app.close(): onModuleDestroy of every service (schedulers stop, outbox relay stops, the Prisma pools are disconnected);
 *   5. exit 0. If this takes longer than GRACEFUL_SHUTDOWN_TIMEOUT_MS (default 20 s, below the 30 s docker grace) the process logs it and exits 1.
 * Nest's enableShutdownHooks() is deliberately not used: it closes the application (and so the database pools) at once, concurrently with the HTTP server,
 * which is the cut this change removes. The same lifecycle hooks run, in the right order, from app.close() below.
 */
const log = new Logger('shutdown');
let draining = false;
const inflight = new Set<Promise<unknown>>();

export const isShuttingDown = () => draining;
export const resetShutdownStateForTests = () => { draining = false; inflight.clear(); };

export function shutdownTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.GRACEFUL_SHUTDOWN_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : 20_000;
}
const readinessDelayMs = (env: NodeJS.ProcessEnv = process.env) => { const n = Number(env.READINESS_DRAIN_DELAY_MS); return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 10_000) : 0; };

/** Work the shutdown must wait for (a promise returned by a job tick, a batch). */
export function trackInFlight<T>(p: Promise<T>): Promise<T> {
  inflight.add(p);
  const done = () => { inflight.delete(p); };
  p.then(done, done);
  return p;
}

/** Before listen(): readiness flips to 503 as soon as shutdown starts (registered ahead of the routes). */
export function installReadinessGuard(app: INestApplication, prefix = 'api/v1'): void {
  (app as unknown as { use: (p: string, f: (req: unknown, res: any, next: () => void) => void) => void }).use(`/${prefix}/health/ready`, (_req, res, next) => {
    if (!draining) { next(); return; }
    res.status(503).set('Connection', 'close').json({ code: 'NOT_READY', message: 'shutting down' });
  });
}

/** After the modules exist: outbox batches are tracked, and none starts once the shutdown has begun. */
export function trackOutbox(app: INestApplication): void {
  let found: OutboxService;
  try { found = app.get(OutboxService, { strict: false }); } catch { return; }
  const outbox = found;
  const orig = outbox.processBatch.bind(outbox);
  outbox.processBatch = ((limit?: number) => draining ? Promise.resolve({ processed: 0, sent: 0, failed: 0, dead: 0 }) : trackInFlight(orig(limit))) as typeof outbox.processBatch;
}

async function drainInFlight(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight]);
}

export interface ShutdownOptions { timeoutMs?: number; exit?: (code: number) => void }

export async function gracefulShutdown(app: INestApplication, signal: string, o: ShutdownOptions = {}): Promise<number> {
  if (draining) return 0;
  draining = true;
  const t0 = Date.now();
  const exit = o.exit ?? ((c: number) => process.exit(c));
  const timeoutMs = o.timeoutMs ?? shutdownTimeoutMs();
  const server = app.getHttpServer() as Server;
  log.log(`${signal}: draining (ready=503, no new connections, in-flight work finishes, limit ${timeoutMs} ms)`);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; log.error(`drain did not finish within ${timeoutMs} ms: forcing exit 1`); try { server.closeAllConnections?.(); } catch { /* best effort */ } exit(1); }, timeoutMs);
  timer.unref?.();
  let sweep: NodeJS.Timeout | undefined;
  try {
    const delay = readinessDelayMs();
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (server.listening) {
      const closed = new Promise<void>((r) => server.close(() => r()));
      sweep = setInterval(() => server.closeIdleConnections?.(), 100);
      await closed;
      clearInterval(sweep);
    }
    await drainInFlight();
    await app.close();
    if (timedOut) return 1;
    clearTimeout(timer);
    log.log(`drained and closed in ${Date.now() - t0} ms: exit 0`);
    exit(0);
    return 0;
  } catch (e) {
    clearTimeout(timer); if (sweep) clearInterval(sweep);
    log.error(`shutdown failed: ${(e as Error)?.message ?? e}`);
    if (!timedOut) exit(1);
    return 1;
  }
}

export function installGracefulShutdown(app: INestApplication, o: ShutdownOptions = {}): void {
  trackOutbox(app);
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => { if (draining) { log.warn(`${sig} again: already draining`); return; } void gracefulShutdown(app, sig, o); });
  }
}
