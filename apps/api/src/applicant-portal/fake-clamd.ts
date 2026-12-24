import { createServer, type Server, type Socket } from 'node:net';

/**
 * A synthetic clamd for tests (NO real malware and no ClamAV needed): speaks the INSTREAM and VERSION commands, finds the harmless EICAR test string in the stream
 * and answers like clamd does. `mode` makes it misbehave: `silent` never answers (timeout), `garbage` answers nonsense, `error` answers a clamd ERROR line.
 */
export type FakeClamdMode = 'normal' | 'silent' | 'garbage' | 'error';
export interface FakeClamd { port: number; scans: number; close(): Promise<void> }
const EICAR = Buffer.from('EICAR-STANDARD-ANTIVIRUS-TEST-FILE');

export async function startFakeClamd(mode: FakeClamdMode = 'normal'): Promise<FakeClamd> {
  const state = { scans: 0 };
  const sockets = new Set<Socket>();
  const server: Server = createServer((sock) => {
    sockets.add(sock); sock.on('close', () => sockets.delete(sock)); sock.on('error', () => undefined);
    let buf: Buffer = Buffer.alloc(0);
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.subarray(0, 9).toString() === 'zVERSION\0') { sock.end('ClamAV 1.4.0-fake/1/Mon\0'); return; }
      if (buf.subarray(0, 10).toString() !== 'zINSTREAM\0') return;
      // [4-byte length][data]... terminated by a zero length
      let off = 10; const parts: Buffer[] = [];
      for (;;) {
        if (buf.length < off + 4) return;
        const n = buf.readUInt32BE(off); off += 4;
        if (n === 0) break;
        if (buf.length < off + n) return;
        parts.push(buf.subarray(off, off + n)); off += n;
      }
      state.scans++;
      if (mode === 'silent') return;
      if (mode === 'garbage') { sock.end('lorem ipsum\0'); return; }
      if (mode === 'error') { sock.end('INSTREAM size limit exceeded. ERROR\0'); return; }
      sock.end(Buffer.concat(parts).includes(EICAR) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { port, get scans() { return state.scans; }, close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }) };
}
