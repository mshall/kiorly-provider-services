import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { documentEngine as de } from '@kiorly/engines';
import { docIntelConfig } from './doc-intel-config';
import { FixtureEngine, TesseractEngine, parseTsv } from './tesseract-engine';

const FIX = join(__dirname, '../../test/fixtures/doc-intel');
const cfg = docIntelConfig({ KX_ENV: 'test' } as NodeJS.ProcessEnv);
const have = (() => { try { execFileSync(cfg.tesseractBin, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
// CI installs the engine and sets KX_DOC_INTEL_REQUIRE_REAL=1: there the real-engine tests must run (a missing binary fails the suite instead of skipping it)
const real = process.env.KX_DOC_INTEL_REQUIRE_REAL === '1' ? it : have ? it : it.skip;

describe('docIntelConfig', () => {
  it('allows the fixture only outside production and only when asked for', () => {
    expect(docIntelConfig({ KX_ENV: 'test' } as never).allowFixture).toBe(false);
    expect(docIntelConfig({ KX_ENV: 'test', KX_DOC_INTEL_MODE: 'fixture' } as never).allowFixture).toBe(true);
    expect(docIntelConfig({ KX_ENV: 'prod', KX_DOC_INTEL_MODE: 'fixture' } as never).allowFixture).toBe(false);
    expect(docIntelConfig({ KX_ENV: 'production', KX_DOC_INTEL_ALLOW_FIXTURE: 'true' } as never).allowFixture).toBe(false);
  });
  it('bounds its numeric settings and supports switching the engine off', () => {
    const c = docIntelConfig({ KX_DOC_INTEL_MAX_PAGES: '999', KX_DOC_INTEL_CONCURRENCY: '0', KX_DOC_INTEL_TIMEOUT_MS: 'x', KX_DOC_INTEL_ENGINE: 'off' } as never);
    expect([c.maxPages, c.concurrency, c.timeoutMs, c.engine]).toEqual([3, 2, 60000, 'off']);
  });
});

describe('parseTsv', () => {
  const head = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
  it('groups words into lines, keeps confidence, reads the page size and skips layout rows', () => {
    const tsv = [head, '1\t1\t0\t0\t0\t0\t0\t0\t1654\t1169\t-1\t', '4\t1\t1\t1\t1\t0\t1\t1\t5\t5\t-1\t', '5\t1\t1\t1\t1\t1\t1\t1\t5\t5\t91.5\tNumber:', '5\t1\t1\t1\t1\t2\t1\t1\t5\t5\t88\tML-551259', '5\t1\t1\t1\t2\t1\t1\t1\t5\t5\t-1\t', '5\t1\t1\t1\t2\t2\t1\t1\t5\t5\t70\tDate'].join('\n');
    const r = parseTsv(tsv);
    expect(r.width).toBe(1654); expect(r.lines.map((l) => l.text)).toEqual(['Number: ML-551259', 'Date']); expect(r.lines[0]!.words[1]).toEqual({ text: 'ML-551259', confidence: 88 });
  });
  it('rejects output it cannot understand instead of guessing', () => { expect(() => parseTsv('garbage\nrow')).toThrow('UNEXPECTED_TESSERACT_OUTPUT'); });
});

describe('FixtureEngine', () => {
  it('never reads the bytes and says so on the page it returns', async () => {
    const o = await new FixtureEngine().recognise({ bytes: Buffer.from('not an image'), mimeType: 'image/png', languages: ['en'] });
    expect(o.mode).toBe('FIXTURE'); expect(o.lines[0]!.text).toMatch(/not read/);
    const a = de.analyseOcr(o, { inputSha256: 'a'.repeat(64), declaredKind: 'LICENCE', now: new Date() });
    expect(a.provenance.source).toBe('FIXTURE'); expect(a.fields).toEqual([]); expect(a.route).not.toBe('HUMAN_CONFIRM');
  });
});

describe('TesseractEngine', () => {
  it('reports unavailable (not a crash, not a result) when the binary is missing', async () => {
    const e = new TesseractEngine({ ...cfg, tesseractBin: '/nonexistent/tesseract' });
    expect(await e.health()).toEqual({ ok: false, code: 'BINARY_NOT_AVAILABLE' });
    expect((await de.resolveEngine([e], { environment: 'test' }))).toMatchObject({ state: 'UNAVAILABLE', code: 'ENGINE_UNHEALTHY' });
  });
  it('refuses a type it cannot read (HEIC) before touching the disk', async () => {
    await expect(new TesseractEngine(cfg).recognise({ bytes: Buffer.from('x'), mimeType: 'image/heic', languages: ['en'] })).rejects.toBeInstanceOf(de.EngineUnsupported);
  });
  const read = async (f: string, declared: string) => {
    const e = new TesseractEngine(cfg); expect(await e.health()).toEqual({ ok: true });
    const bytes = readFileSync(join(FIX, f)); const o = await e.recognise({ bytes, mimeType: 'image/jpeg', languages: de.LANGS });
    return { o, a: de.analyseOcr(o, { inputSha256: 'b'.repeat(64), declaredKind: declared, now: new Date() }) };
  };
  const truth = JSON.parse(readFileSync(join(FIX, 'truth.json'), 'utf8')) as Record<string, { fields: Record<string, string> }>;
  real('reads the synthetic English licence for real (local engine, provenance LOCAL, a person still decides)', async () => {
    const { o, a } = await read('en-licence-clean.jpg', 'professional_licence');
    expect(o.mode).toBe('LOCAL'); expect(a.provenance.source).toBe('LOCAL'); expect(a.classification.kind).toBe('PROFESSIONAL_LICENCE'); expect(a.classification.matchesDeclared).toBe(true);
    const t = truth['en-licence-clean.jpg']!.fields;
    for (const k of ['full_name', 'document_number', 'issue_date', 'expiry_date']) expect(a.fields.find((f) => f.name === k)?.value).toBe(t[k]);
    expect(a.decisionRequired).toBe(true); expect(a.notAssessed.authenticity).toBe('NOT_ASSESSED');
  }, 60000);
  real('reads the synthetic Arabic licence for real', async () => {
    const { a } = await read('ar-licence-clean.jpg', 'professional_licence'); const t = truth['ar-licence-clean.jpg']!.fields;
    expect(a.classification.kind).toBe('PROFESSIONAL_LICENCE');
    for (const k of ['full_name', 'document_number', 'issue_date', 'expiry_date']) expect(a.fields.find((f) => f.name === k)?.value).toBe(t[k]);
  }, 60000);
  real('reads a degraded French page and keeps a person in the loop', async () => {
    const { a } = await read('fr-commercial-degraded.jpg', 'commercial_registration'); expect(a.classification.kind).toBe('COMMERCIAL_REGISTRATION');
    expect(a.fields.find((f) => f.name === 'document_number')?.value).toBe(truth['fr-commercial-degraded.jpg']!.fields.document_number); expect(a.route).not.toBe('ASK_PROVIDER_REPLACE');
  }, 60000);
  real('sends an unreadable page back for replacement and invents no field', async () => {
    const { a } = await read('en-licence-blurry.jpg', 'professional_licence');
    expect(a.quality.verdict).toBe('BLUR'); expect(a.route).toBe('ASK_PROVIDER_REPLACE'); expect(a.fields).toEqual([]);
  }, 60000);
  real('reads a Spanish national ID delivered as a PDF (pages are rasterised first)', async () => {
    const e = new TesseractEngine(cfg); const o = await e.recognise({ bytes: readFileSync(join(FIX, 'es-national-id.pdf')), mimeType: 'application/pdf', languages: de.LANGS });
    const a = de.analyseOcr(o, { inputSha256: 'c'.repeat(64), declaredKind: 'national_id', now: new Date() }); const t = truth['es-national-id.pdf']!.fields;
    expect(o.pages).toBe(1); expect(a.classification.kind).toBe('NATIONAL_ID');
    for (const k of ['full_name', 'document_number', 'issue_date', 'expiry_date']) expect(a.fields.find((f) => f.name === k)?.value).toBe(t[k]);
  }, 60000);
  real('removes its private working folder after every read', async () => {
    const before = readdirSync(tmpdir()).filter((n) => n.startsWith('kx-docintel-')).length; await read('en-licence-clean.jpg', 'x');
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith('kx-docintel-')).length).toBe(before);
  }, 60000);
});
