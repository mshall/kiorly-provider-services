import { createConnection, type Socket } from 'node:net';
import { MockMalwareScanner, type MalwareScanner, type MalwareScanOutcome } from '../onboarding-import/onboarding-import-public';
import { isProductionLikeEnv } from '../provider-applications/provider-applications-public';

/**
 * Applicant upload scanning (OB-14, W345): a local, open-source scanner (ClamAV `clamd` over its INSTREAM protocol, in a container or sidecar), no
 * external provider and no applicant byte leaves the host. The scanner sits behind the shared `MalwareScanner` port, so another engine (or the
 * provider-agnostic `malware_scan` provider port, `KX_WIRE_MALWARE=true`) replaces it without touching the portal. FAIL CLOSED: any connection error,
 * timeout, size refusal or unexpected reply throws `ScannerUnavailableError`, which the portal turns into 503 SCAN_UNAVAILABLE with nothing stored.
 */
export class ScannerUnavailableError extends Error {
  readonly code = 'APPLICANT_SCANNER_UNAVAILABLE';
  constructor(message: string) { super(message); this.name = 'ScannerUnavailableError'; }
}

export type ClamdOptions = {
  host: string;
  port: number;
  timeoutMs: number;
  /** Bytes per INSTREAM chunk (clamd's StreamMaxLength must be at least the largest upload). */
  chunkBytes?: number;
  /** Test seam: open the connection (default: a TCP socket to host:port). */
  connect?: () => Socket;
};

const MAX_REPLY_BYTES = 1024;

/** One clamd command over one connection (null-terminated `z` commands), resolving with the reply text. */
function clamdExchange(opts: ClamdOptions, command: 'INSTREAM' | 'VERSION', payload?: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = opts.connect ? opts.connect() : createConnection({ host: opts.host, port: opts.port });
    let reply = '';
    let done = false;
    const finish = (err: Error | null, value?: string) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (err) reject(new ScannerUnavailableError(err.message)); else resolve(value ?? '');
    };
    socket.setTimeout(opts.timeoutMs, () => finish(new Error(`clamd timed out after ${opts.timeoutMs}ms`)));
    socket.on('error', (e) => finish(new Error(`clamd connection failed: ${e.message}`)));
    socket.on('data', (d: Buffer) => { reply += d.toString('utf8'); if (reply.length > MAX_REPLY_BYTES) finish(new Error('clamd reply too long')); });
    // clamd replies, then closes (INSTREAM) or terminates the reply with a NUL (z-commands)
    socket.on('close', () => finish(null, reply.replace(/\0/g, '').trim()));
    socket.on('connect', () => {
      socket.write(`z${command}\0`);
      if (command !== 'INSTREAM' || !payload) return;
      const chunk = Math.max(1024, opts.chunkBytes ?? 64 * 1024);
      for (let i = 0; i < payload.length; i += chunk) {
        const part = payload.subarray(i, i + chunk);
        const len = Buffer.alloc(4); len.writeUInt32BE(part.length, 0);
        socket.write(len); socket.write(part);
      }
      socket.write(Buffer.alloc(4)); // zero-length chunk ends the stream
    });
  });
}

/** Parses a clamd INSTREAM reply: `stream: OK`, `stream: <signature> FOUND`, or an error (which is never a clean verdict). */
export function parseClamdReply(reply: string): { clean: boolean; signature?: string } {
  const r = reply.trim();
  if (/^stream:\s*OK$/i.test(r)) return { clean: true };
  const found = r.match(/^stream:\s*(.+?)\s+FOUND$/i);
  if (found) return { clean: false, signature: found[1]!.trim() };
  throw new ScannerUnavailableError(`clamd gave no verdict: ${r.slice(0, 120)}`);
}

export class ClamdMalwareScanner implements MalwareScanner {
  private version: string | null = null;
  constructor(private readonly opts: ClamdOptions) {}

  async scan(buf: Buffer): Promise<MalwareScanOutcome> {
    const verdict = parseClamdReply(await clamdExchange(this.opts, 'INSTREAM', buf));
    this.version ??= (await clamdExchange({ ...this.opts, timeoutMs: Math.min(this.opts.timeoutMs, 3000) }, 'VERSION').catch(() => 'clamd')).slice(0, 80);
    return { ...verdict, engine: 'clamav-clamd', engineVersion: this.version };
  }
}

export type ApplicantScannerMode = 'clamd' | 'mock';

/**
 * Chooses the applicant upload scanner. `APPLICANT_MALWARE_SCANNER=clamd|mock` decides; unset means clamd when a clamd host is configured or the
 * environment is production-like (KIORLY_ENV prod/pilot), otherwise the EICAR mock so a developer machine and unit tests need no scanner.
 * In a production-like environment the mock is never used: asking for it returns `null` and every upload is refused (fail closed).
 */
export function applicantScannerFromEnv(env: NodeJS.ProcessEnv = process.env): MalwareScanner | null {
  const prodLike = isProductionLikeEnv(env);
  const asked = String(env.APPLICANT_MALWARE_SCANNER ?? '').trim().toLowerCase();
  const mode: ApplicantScannerMode = asked === 'clamd' || asked === 'mock' ? asked : (env.APPLICANT_CLAMD_HOST || prodLike ? 'clamd' : 'mock');
  if (mode === 'mock') return prodLike ? null : new MockMalwareScanner();
  const timeout = Number(env.APPLICANT_CLAMD_TIMEOUT_MS ?? 10_000);
  return new ClamdMalwareScanner({
    host: String(env.APPLICANT_CLAMD_HOST ?? '').trim() || '127.0.0.1',
    port: Number(env.APPLICANT_CLAMD_PORT ?? 3310) || 3310,
    timeoutMs: Number.isFinite(timeout) && timeout >= 500 ? Math.min(Math.floor(timeout), 60_000) : 10_000,
  });
}
