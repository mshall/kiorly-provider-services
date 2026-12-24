import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { documentEngine as de } from '@kiorly/engines';
import type { DocIntelConfig } from './doc-intel-config';

const run = promisify(execFile);
const TESS_LANG: Record<de.Lang, string> = { ar: 'ara', en: 'eng', fr: 'fra', es: 'spa' };
const REQUIRED_PACKS = ['ara', 'eng', 'fra', 'spa'];

/** Counts running reads so a burst cannot starve the API process (each Tesseract read is single-threaded by design). */
class Gate {
  private running = 0; private waiting: Array<() => void> = [];
  constructor(private readonly max: number) {}
  async use<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try { return await fn(); } finally { this.running--; this.waiting.shift()?.(); }
  }
}

/** Parses Tesseract TSV: one OcrLine per (block, paragraph, line); words with negative confidence are layout rows and are skipped. */
export function parseTsv(tsv: string): { lines: de.OcrLine[]; width?: number; height?: number } {
  const rows = tsv.split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean); const head = rows.shift()?.split('\t') ?? [];
  const ix = (n: string) => head.indexOf(n); const [iL, iB, iP, iLn, iW, iC, iT, iWd, iH] = ['level', 'block_num', 'par_num', 'line_num', 'word_num', 'conf', 'text', 'width', 'height'].map(ix) as [number, number, number, number, number, number, number, number, number];
  if (iL < 0 || iT < 0 || iC < 0) throw new Error('UNEXPECTED_TESSERACT_OUTPUT');
  const lines = new Map<string, de.OcrWord[]>(); let width: number | undefined; let height: number | undefined;
  for (const r of rows) {
    const c = r.split('\t'); if (c.length <= iT) continue;
    if (c[iL] === '1') { width = Number(c[iWd]) || undefined; height = Number(c[iH]) || undefined; continue; }
    if (c[iL] !== '5') continue;
    const conf = Number(c[iC]); const text = (c[iT] ?? '').trim(); if (!text || !(conf >= 0)) continue;
    const key = `${c[iB]}.${c[iP]}.${c[iLn]}`; const arr = lines.get(key) ?? []; arr.push({ text, confidence: conf }); lines.set(key, arr); void iW;
  }
  return { width, height, lines: [...lines.values()].map((ws) => ({ words: ws, text: ws.map((w) => w.text).join(' '), confidence: ws.reduce((s, w) => s + w.confidence, 0) / ws.length })) };
}

/** LOCAL engine: runs the Tesseract binary (and pdftoppm for PDFs) as child processes, no shell, a private temp folder per read that is always removed. */
export class TesseractEngine implements de.DocumentEnginePort {
  private ver = 'unknown'; private healthy: { at: number; ok: boolean; code?: string } | null = null; private readonly gate: Gate;
  constructor(private readonly cfg: DocIntelConfig) { this.gate = new Gate(cfg.concurrency); }
  get info(): de.EngineInfo { return { id: 'tesseract', version: this.ver, mode: 'LOCAL', languages: ['ar', 'en', 'fr', 'es'], residency: 'IN_PROCESS_HOST', mimeTypes: ['image/jpeg', 'image/png', 'application/pdf'] }; }

  /** The binary answers and all four language packs are installed. Cached for 30 s so a busy queue does not spawn a process per call. */
  async health(): Promise<{ ok: boolean; code?: string }> {
    if (this.healthy && Date.now() - this.healthy.at < 30_000) return this.healthy;
    let r: { ok: boolean; code?: string };
    try {
      const v = await run(this.cfg.tesseractBin, ['--version'], { timeout: 10_000 }); const first = `${v.stdout}${v.stderr}`.split('\n')[0] ?? ''; this.ver = first.replace(/^tesseract\s*/i, '').trim() || 'unknown';
      const l = await run(this.cfg.tesseractBin, ['--list-langs'], { timeout: 10_000 }); const have = new Set(`${l.stdout}\n${l.stderr}`.split('\n').map((x) => x.trim()));
      const missing = REQUIRED_PACKS.filter((p) => !have.has(p)); r = missing.length ? { ok: false, code: `MISSING_LANGUAGE_PACKS_${missing.join('_')}` } : { ok: true };
    } catch { r = { ok: false, code: 'BINARY_NOT_AVAILABLE' }; }
    this.healthy = { at: Date.now(), ...r }; return r;
  }

  async recognise(i: de.RecogniseInput): Promise<de.OcrResult> {
    if (!this.info.mimeTypes.includes(i.mimeType)) throw new de.EngineUnsupported(i.mimeType);
    const t0 = Date.now(); const dir = join(tmpdir(), `kx-docintel-${randomBytes(12).toString('hex')}`);
    await mkdir(dir, { mode: 0o700 });
    try {
      return await this.gate.use(async () => {
        const pages: string[] = [];
        if (i.mimeType === 'application/pdf') {
          await writeFile(join(dir, 'in.pdf'), i.bytes, { mode: 0o600 });
          await run(this.cfg.pdftoppmBin, ['-r', '200', '-l', String(this.cfg.maxPages), '-png', join(dir, 'in.pdf'), join(dir, 'p')], { timeout: this.cfg.timeoutMs });
          pages.push(...(await readdir(dir)).filter((f) => /^p-\d+\.png$/.test(f)).sort().map((f) => join(dir, f)));
          if (!pages.length) throw new de.EngineUnsupported(i.mimeType);
        } else { const p = join(dir, i.mimeType === 'image/png' ? 'in.png' : 'in.jpg'); await writeFile(p, i.bytes, { mode: 0o600 }); pages.push(p); }
        const langs = (i.languages.length ? i.languages : (['ar', 'en', 'fr', 'es'] as de.Lang[])).map((l) => TESS_LANG[l]).join('+');
        const lines: de.OcrLine[] = []; let width: number | undefined; let height: number | undefined;
        for (const p of pages) {
          const o = await run(this.cfg.tesseractBin, [p, 'stdout', '-l', langs, '--psm', '6', 'tsv'], { timeout: this.cfg.timeoutMs, maxBuffer: 20_000_000, env: { PATH: process.env.PATH ?? '', OMP_THREAD_LIMIT: '1', ...(process.env.TESSDATA_PREFIX ? { TESSDATA_PREFIX: process.env.TESSDATA_PREFIX } : {}) } });
          const t = parseTsv(o.stdout); lines.push(...t.lines); width ??= t.width; height ??= t.height;
        }
        return { engineId: 'tesseract', engineVersion: this.ver, mode: 'LOCAL' as const, languages: (i.languages.length ? [...i.languages] : ['ar', 'en', 'fr', 'es']) as de.Lang[], lines, pages: pages.length, imageWidth: width, imageHeight: height, durationMs: Date.now() - t0 };
      });
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}

/** Development and test only. It never reads the bytes and returns a page that says so; the resolver refuses it in production and unless it was asked for. */
export class FixtureEngine implements de.DocumentEnginePort {
  readonly info: de.EngineInfo = { id: 'fixture', version: '1', mode: 'FIXTURE', languages: ['ar', 'en', 'fr', 'es'], residency: 'NONE', mimeTypes: ['image/jpeg', 'image/png', 'application/pdf', 'image/heic'] };
  async health() { return { ok: true }; }
  async recognise(i: de.RecogniseInput): Promise<de.OcrResult> {
    const text = 'FIXTURE (the document was not read)';
    return { engineId: 'fixture', engineVersion: '1', mode: 'FIXTURE', languages: [...i.languages], lines: [{ text, confidence: 99, words: text.split(' ').map((t) => ({ text: t, confidence: 99 })) }], pages: 1, imageWidth: 1600, durationMs: 0 };
  }
}
