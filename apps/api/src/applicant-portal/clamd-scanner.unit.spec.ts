import { applicantScannerFromEnv, ClamdMalwareScanner, parseClamdReply, ScannerUnavailableError } from './clamd-scanner';
import { startFakeClamd, type FakeClamd } from './fake-clamd';

/** Synthetic only: the fake clamd finds the harmless EICAR test string; no real malware, no real ClamAV, no applicant data. */
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
const scanner = (port: number, timeoutMs = 2000) => new ClamdMalwareScanner({ host: '127.0.0.1', port, timeoutMs });

describe('ClamdMalwareScanner (local ClamAV over INSTREAM, fail closed)', () => {
  const open: FakeClamd[] = [];
  const fake = async (m?: Parameters<typeof startFakeClamd>[0]) => { const f = await startFakeClamd(m); open.push(f); return f; };
  afterEach(async () => { await Promise.all(open.splice(0).map((f) => f.close())); });

  it('a clean file is clean, with engine and version', async () => {
    const f = await fake();
    expect(await scanner(f.port).scan(Buffer.from('%PDF-1.4 hello %%EOF'))).toMatchObject({ clean: true, engine: 'clamav-clamd', engineVersion: expect.stringContaining('ClamAV') });
    expect(f.scans).toBe(1);
  });
  it('the EICAR test string is infected, with its signature', async () => {
    const f = await fake();
    expect(await scanner(f.port).scan(Buffer.concat([Buffer.from('%PDF-1.4\n'), EICAR]))).toMatchObject({ clean: false, signature: 'Eicar-Test-Signature' });
  });
  it('streams a file larger than one chunk intact (the signature across a chunk edge is still found)', async () => {
    const f = await fake();
    const big = Buffer.concat([Buffer.alloc(64 * 1024 - 10, 7), EICAR, Buffer.alloc(200 * 1024, 7)]);
    expect((await scanner(f.port).scan(big)).clean).toBe(false);
    expect((await scanner(f.port).scan(Buffer.alloc(300 * 1024, 7))).clean).toBe(true);
  });
  it('FAILS CLOSED: nothing listening, a silent scanner, a garbage reply and a clamd ERROR all throw ScannerUnavailableError (never a clean verdict)', async () => {
    const down = await fake(); const port = down.port; await down.close(); open.length = 0;
    await expect(scanner(port).scan(Buffer.from('x'))).rejects.toBeInstanceOf(ScannerUnavailableError);
    const silent = await fake('silent');
    await expect(scanner(silent.port, 500).scan(Buffer.from('x'))).rejects.toThrow(/timed out/);
    const garbage = await fake('garbage');
    await expect(scanner(garbage.port).scan(Buffer.from('x'))).rejects.toThrow(/no verdict/);
    const error = await fake('error');
    await expect(scanner(error.port).scan(Buffer.from('x'))).rejects.toBeInstanceOf(ScannerUnavailableError);
  });
  it('parses only an explicit OK or FOUND', () => {
    expect(parseClamdReply('stream: OK')).toEqual({ clean: true });
    expect(parseClamdReply('stream: Win.Test.EICAR_HDB-1 FOUND')).toEqual({ clean: false, signature: 'Win.Test.EICAR_HDB-1' });
    for (const bad of ['', 'stream: ERROR', 'OK', 'stream: OKAY maybe', 'INSTREAM size limit exceeded. ERROR']) expect(() => parseClamdReply(bad)).toThrow(ScannerUnavailableError);
  });
});

describe('applicantScannerFromEnv', () => {
  it('uses the EICAR mock on a developer machine, ClamAV when a host is set, and refuses the mock in a production-like environment', async () => {
    expect((await applicantScannerFromEnv({})!.scan(EICAR)).engine).toBe('mock');
    expect(applicantScannerFromEnv({ APPLICANT_CLAMD_HOST: 'clamav.internal' })).toBeInstanceOf(ClamdMalwareScanner);
    expect(applicantScannerFromEnv({ KIORLY_ENV: 'prod' })).toBeInstanceOf(ClamdMalwareScanner); // production-like defaults to the real scanner
    expect(applicantScannerFromEnv({ KIORLY_ENV: 'pilot' })).toBeInstanceOf(ClamdMalwareScanner);
    expect(applicantScannerFromEnv({ KIORLY_ENV: 'prod', APPLICANT_MALWARE_SCANNER: 'mock' })).toBeNull(); // never the mock in production-like: every upload is refused
    expect(applicantScannerFromEnv({ KIORLY_ENV: 'test', APPLICANT_MALWARE_SCANNER: 'clamd' })).toBeInstanceOf(ClamdMalwareScanner);
  });
});
