'use strict';
// Jest reporter: turns "timeout exceeded when trying to connect" / "Unable to start a transaction in the given time" into an attributable event.
//
// Those messages are produced by the CLIENT: a pool or transaction wait that expired. Whether the cause is the Postgres server, an exhausted pool or the Node process
// itself (a synchronous stall: module evaluation of a new test file, a long GC pause with a multi-GB heap, a starved runner) cannot be told from the message. With
// `--runInBand` the tests and this reporter share one process, so the process's own event-loop delay and GC pauses are exactly what the pool timer experienced.
//
// Always printed: one line per file only when the file stalled the loop for >= 1 s, and a summary at the end (worst stalls, peak heap). On a connection-class failure: a block with
// the stall and GC figures of that file, memory, load average and a bounded look at the server's sessions. Nothing here changes a result.
const { monitorEventLoopDelay, PerformanceObserver } = require('node:perf_hooks');
const os = require('node:os');

const SIGNATURE = /timeout exceeded when trying to connect|Unable to start a transaction in the given time|Connection terminated|too many clients|ECONNRESET|ECONNREFUSED/;
const mb = (n) => Math.round(n / 1e6);
const rel = (p) => p.replace(/^.*\/apps\/api\//, '');

class DiagReporter {
  constructor() {
    this.h = monitorEventLoopDelay({ resolution: 10 });
    this.h.enable();
    this.gc = { max: 0, total: 0, n: 0 };
    this.obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) { this.gc.max = Math.max(this.gc.max, e.duration); this.gc.total += e.duration; this.gc.n++; } });
    this.obs.observe({ entryTypes: ['gc'] });
    this.rows = [];
    this.peakHeap = 0;
  }

  onTestFileStart() {
    this.h.reset();
    this.gc = { max: 0, total: 0, n: 0 };
    this.t0 = Date.now();
  }

  async onTestFileResult(test, result) {
    const m = process.memoryUsage();
    const row = { file: rel(test.path), ms: Date.now() - this.t0, stallMs: Math.round(this.h.max / 1e6), gcMaxMs: Math.round(this.gc.max), gcTotalMs: Math.round(this.gc.total), heapMb: mb(m.heapUsed), rssMb: mb(m.rss) };
    this.peakHeap = Math.max(this.peakHeap, row.heapMb);
    this.rows.push(row);
    if (row.stallMs >= 1000) process.stderr.write(`[diag] ${row.file}: event loop blocked ${row.stallMs} ms (gc max ${row.gcMaxMs} ms), heap ${row.heapMb} MB\n`);
    const hit = (result.testResults || []).filter((t) => t.status === 'failed' && SIGNATURE.test((t.failureMessages || []).join('\n')));
    if (!hit.length) return;
    const lines = [`[diag] CONNECTION-CLASS FAILURE in ${row.file}: ${hit.map((t) => `"${t.fullName}"`).join('; ')}`,
      `[diag]   this process, while the file ran (${row.ms} ms): event loop blocked up to ${row.stallMs} ms, GC pause max ${row.gcMaxMs} ms (total ${row.gcTotalMs} ms), heap ${row.heapMb} MB, rss ${row.rssMb} MB`,
      `[diag]   host: load ${os.loadavg().map((x) => x.toFixed(1)).join('/')}, ${os.cpus().length} cpus, free memory ${mb(os.freemem())} MB of ${mb(os.totalmem())} MB`,
      `[diag]   reading it: a loop stall near or above the pool limit (5000 ms connect, 2000 ms transaction wait) means the Node process, not Postgres, was unavailable; a short stall plus many sessions below means an exhausted pool or server.`];
    try {
      const { Client } = require('pg');
      const c = new Client({ connectionString: process.env.KX_TEST_ADMIN_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/postgres', connectionTimeoutMillis: 3000, statement_timeout: 3000 });
      await c.connect();
      try {
        const s = await c.query(`SELECT coalesce(state,'(background)') AS state, count(*)::int AS n FROM pg_stat_activity GROUP BY 1 ORDER BY 2 DESC`);
        const q = await c.query(`SELECT current_setting('max_connections') AS max_connections, (SELECT count(*)::int FROM pg_stat_activity) AS sessions`);
        lines.push(`[diag]   postgres: ${q.rows[0].sessions} sessions of max_connections ${q.rows[0].max_connections}: ${s.rows.map((r) => `${r.state}=${r.n}`).join(', ')}`);
      } finally { await c.end().catch(() => undefined); }
    } catch (e) { lines.push(`[diag]   postgres: not reachable for a diagnostic query (${String(e.message).split('\n')[0]})`); }
    process.stderr.write(`${lines.join('\n')}\n`);
  }

  onRunComplete() {
    if (!this.rows.length) return;
    const worst = [...this.rows].sort((a, b) => b.stallMs - a.stallMs).slice(0, 3).map((r) => `${r.file} ${r.stallMs} ms`).join(', ');
    process.stderr.write(`[diag] ${this.rows.length} files: peak heap ${this.peakHeap} MB, worst event-loop stalls: ${worst}\n`);
    this.h.disable(); this.obs.disconnect();
  }
}

module.exports = DiagReporter;
