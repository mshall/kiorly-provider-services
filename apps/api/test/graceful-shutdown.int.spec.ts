import { ChildProcess, spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { Client } from 'pg';
import { testDatabaseUrl } from './db-url';

/**
 * W560: the REAL provider process (bootstrapProvider) gets SIGTERM while a slow HTTP request and a slow outbox batch are in flight.
 * It must stop accepting connections, finish both, close the database pools and exit 0 within the bound (W558 measured exit 137 on TEST).
 */
const API_DIR = path.resolve(__dirname, '..');
const PORT = 4700 + Math.floor(Math.random() * 200);
const BOUND_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function waitFor(out: { text: string }, marker: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const i = setInterval(() => {
      if (out.text.includes(marker)) { clearInterval(i); resolve(); }
      else if (Date.now() - t0 > ms) { clearInterval(i); reject(new Error(`timeout waiting for ${marker}; output tail:\n${out.text.slice(-1500)}`)); }
    }, 50);
  });
}
const connectOnce = (port: number) => new Promise<'open' | 'refused'>((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); resolve('open'); });
  s.once('error', () => resolve('refused'));
});

describe('graceful shutdown (real process, SIGTERM)', () => {
  let child: ChildProcess | undefined;
  afterEach(() => { if (child && child.exitCode === null) child.kill('SIGKILL'); });

  it('drains the in-flight request and the outbox batch, refuses new connections, closes the pools and exits 0 within the bound', async () => {
    const pre = new Client({ connectionString: testDatabaseUrl().replace(/\?schema=.*$/, '') }); await pre.connect();
    try { await pre.query(`DELETE FROM "OutboxEvent" WHERE type = 'w560.slow'`); } finally { await pre.end(); }
    const out = { text: '' };
    child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', 'test/support/shutdown-child.ts'], {
      cwd: API_DIR,
      env: { ...process.env, PORT: String(PORT), JOBS_ENABLED: 'true', JOBS_RUN_ON_START: 'false', OUTBOX_POLL_INTERVAL_MS: '250', DATABASE_URL: testDatabaseUrl(), TS_NODE_PROJECT: path.join(API_DIR, 'tsconfig.json'), SLOW_MS: '3000', OUTBOX_SLOW_MS: '2000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (d) => { out.text += d; });
    child.stderr!.on('data', (d) => { out.text += d; });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child!.once('exit', (code, signal) => r({ code, signal })));

    await waitFor(out, 'CHILD_READY', 120_000);

    // slow in-flight request on its own connection
    const slow = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: PORT, path: '/__slow', agent: new http.Agent({ keepAlive: false }) }, (res) => {
        let body = ''; res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
    });
    await waitFor(out, 'SLOW_STARTED', 10_000);
    await waitFor(out, 'OUTBOX_STARTED', 10_000);

    const t0 = Date.now();
    child.kill('SIGTERM');

    // new connections are refused while the in-flight work is still running
    let refused = false;
    for (let i = 0; i < 20 && !refused; i++) { refused = (await connectOnce(PORT)) === 'refused'; if (!refused) await sleep(100); }
    expect(refused).toBe(true);
    expect(out.text).not.toContain('SLOW_DONE');

    const res = await slow;
    expect(res).toEqual({ status: 200, body: 'done' });
    const { code, signal } = await exited;
    const elapsed = Date.now() - t0;
    expect({ code, signal }).toEqual({ code: 0, signal: null });
    expect(elapsed).toBeLessThan(BOUND_MS);
    expect(out.text).toContain('OUTBOX_DONE');

    // the outbox batch was finished AND recorded (the pool was still open when it wrote), not cut
    const cl = new Client({ connectionString: testDatabaseUrl().replace(/\?schema=.*$/, '') }); await cl.connect();
    try {
      const r = await cl.query(`SELECT status FROM "OutboxEvent" WHERE type = 'w560.slow'`);
      expect(r.rows.map((x) => x.status)).toEqual(['SENT']);
      // no connection of the stopped process is left on the database
      const left = await cl.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND application_name <> 'psql' AND state IS NOT NULL AND backend_type = 'client backend'`);
      expect(left.rows[0].n).toBe(0);
    } finally { await cl.end(); }
  }, 180_000);
});
