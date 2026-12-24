import { ClamdMalwareScanner } from './clamd-scanner';

/**
 * The same scanner against a REAL ClamAV clamd (container or sidecar). Skipped unless `APPLICANT_CLAMD_LIVE_PORT` is set, so CI without a scanner stays green and
 * a host with one proves the wire. EICAR is the industry test string, not malware. Run: `docker run -d -p 127.0.0.1:55346:3310 clamav/clamav:stable`
 * (an arm64 host needs `--platform linux/amd64`), wait for "clamd started", then `APPLICANT_CLAMD_LIVE_PORT=55346 npm run test:unit -w apps/api`.
 */
const port = Number(process.env.APPLICANT_CLAMD_LIVE_PORT ?? 0);
const live = port ? describe : describe.skip;
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');

live('real clamd', () => {
  const s = new ClamdMalwareScanner({ host: '127.0.0.1', port, timeoutMs: 20_000 });
  it('finds the EICAR test file and passes an ordinary one, with the engine version', async () => {
    // ClamAV matches the EICAR file itself (offset 0), not the string buried inside another file: a real engine, unlike the contains-match mock, passes a PDF with EICAR appended
    const bad = await s.scan(EICAR);
    expect(bad).toMatchObject({ clean: false, engine: 'clamav-clamd' }); expect(bad.signature).toMatch(/eicar/i); expect(bad.engineVersion).toMatch(/ClamAV/);
    expect(await s.scan(Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF'))).toMatchObject({ clean: true, engine: 'clamav-clamd' });
  }, 60_000);
  it('streams a 5 MB file (the upload limit) within the timeout', async () => {
    expect((await s.scan(Buffer.alloc(5 * 1024 * 1024, 0x41))).clean).toBe(true);
  }, 60_000);
});
