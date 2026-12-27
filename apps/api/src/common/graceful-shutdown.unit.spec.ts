import http from 'node:http';
import { gracefulShutdown, installReadinessGuard, isShuttingDown, resetShutdownStateForTests, shutdownTimeoutMs, trackInFlight } from './graceful-shutdown';

const fakeApp = (server: http.Server, closed: string[], use?: (p: string, f: any) => void) => ({
  getHttpServer: () => server, close: async () => { closed.push('app.close'); }, use: use ?? (() => undefined),
}) as any;

describe('graceful shutdown (unit)', () => {
  beforeEach(() => resetShutdownStateForTests());

  it('timeout: default 20 s, configurable, ignores nonsense', () => {
    expect(shutdownTimeoutMs({})).toBe(20_000);
    expect(shutdownTimeoutMs({ GRACEFUL_SHUTDOWN_TIMEOUT_MS: '5000' })).toBe(5000);
    expect(shutdownTimeoutMs({ GRACEFUL_SHUTDOWN_TIMEOUT_MS: 'abc' })).toBe(20_000);
    expect(shutdownTimeoutMs({ GRACEFUL_SHUTDOWN_TIMEOUT_MS: '10' })).toBe(20_000);
  });

  it('ready answers 503 NOT_READY only after shutdown starts', async () => {
    let mw: any; installReadinessGuard(fakeApp(http.createServer(), [], (_p, f) => { mw = f; }));
    const res: any = { status: jest.fn().mockReturnThis(), set: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn(); mw({}, res, next); expect(next).toHaveBeenCalled();
    const server = http.createServer(); const exit = jest.fn();
    await gracefulShutdown(fakeApp(server, []), 'SIGTERM', { exit });
    expect(isShuttingDown()).toBe(true);
    mw({}, res, next);
    expect(res.status).toHaveBeenCalledWith(503); expect(res.json).toHaveBeenCalledWith({ code: 'NOT_READY', message: 'shutting down' });
  });

  it('waits for tracked in-flight work BEFORE app.close(), then exits 0', async () => {
    const order: string[] = []; const exit = jest.fn((c: number) => order.push(`exit ${c}`));
    const server = http.createServer(); await new Promise<void>((r) => server.listen(0, r));
    trackInFlight(new Promise<void>((r) => setTimeout(() => { order.push('work done'); r(); }, 300)));
    await gracefulShutdown({ getHttpServer: () => server, close: async () => { order.push('app.close'); } } as any, 'SIGTERM', { exit });
    expect(order).toEqual(['work done', 'app.close', 'exit 0']);
  });

  it('exits 1 when the drain exceeds the bound', async () => {
    const exit = jest.fn(); const server = http.createServer();
    trackInFlight(new Promise<void>(() => undefined));
    void gracefulShutdown(fakeApp(server, []), 'SIGTERM', { exit, timeoutMs: 1000 });
    await new Promise((r) => setTimeout(r, 1300));
    expect(exit).toHaveBeenCalledWith(1);
  });
});
