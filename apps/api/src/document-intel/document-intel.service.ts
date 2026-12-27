import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { documentEngine as de } from '@kiorly/engines';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { conflict, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { STORAGE, type StorageAdapter } from '@kiorly/platform/common/storage';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { docIntelConfig, type DocIntelConfig } from './doc-intel-config';
import { FixtureEngine, TesseractEngine } from './tesseract-engine';

export const DOC_INTEL_ENGINES = Symbol('KX_DOC_INTEL_ENGINES');
export const DOC_INTEL_CONFIG = Symbol('KX_DOC_INTEL_CONFIG');

/** What may sit in clear on the connection record: no extracted value, no name, no number. */
export interface DocIntelMeta {
  documentId: string; taskKey: string; sha256: string; analysedBy: string; analysedAt: string; retainUntil: string; purgedAt?: string;
  engineId: string; engineVersion: string; mode: de.EngineMode; region: string; languages: de.Lang[];
  route: string; quality: string; kind: string; matchesDeclared: boolean; reasons: string[]; missingRequired: string[];
  reviewState: de.ReviewState; reviewedBy?: string; reviewedAt?: string; humanReviewed: boolean;
}
interface DocEntry { meta: DocIntelMeta; /** AES-GCM field encryption of { analysis, review } (extracted values are personal data) */ blobEnc: string | null }
interface Rec { docIntel?: { docs?: Record<string, DocEntry> }; docIntelPending?: boolean; docIntelHasData?: boolean; documentIntelligence?: Record<string, unknown>; [k: string]: unknown }
export interface ConnRef { id: string; orgRef: string; verification: unknown }
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const dayMs = 86_400_000;

/** The statement every response carries: a read is not a verification (copy lives in the i18n catalogue under these keys). */
export const EXTRACTION_STATEMENT = { notice: de.NOTICE_KEYS.extractionOnly, ...de.NOT_ASSESSED } as const;

@Injectable()
export class DocumentIntelService {
  private readonly fixedCfg?: DocIntelConfig; private readonly engines: de.DocumentEnginePort[];
  /** Read per call (not once at start) so the fence (production, fixture allowed) always reflects the environment the process is in now. */
  private get cfg(): DocIntelConfig { return this.fixedCfg ?? docIntelConfig(); }
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    @Optional() @Inject(DOC_INTEL_ENGINES) injected?: de.DocumentEnginePort[],
    @Optional() @Inject(DOC_INTEL_CONFIG) cfg?: DocIntelConfig,
  ) {
    this.fixedCfg = cfg;
    const c0 = this.cfg;
    // 'off' removes the real engine only; the fixture is still fenced by allowFixture and never resolves in production
    this.engines = injected ?? [...(c0.engine === 'off' ? [] : [new TesseractEngine(c0)]), new FixtureEngine()];
  }

  /** The engine to use now, or the explicit reason there is none. Never a made-up answer. */
  resolve(): Promise<de.EngineResolution> { return de.resolveEngine(this.engines, { environment: this.cfg.environment, allowFixture: this.cfg.allowFixture }); }

  async requireEngine(): Promise<de.DocumentEnginePort> {
    const r = await this.resolve();
    if (r.state === 'UNAVAILABLE') throw conflict('DOC_INTEL_UNAVAILABLE', 'Automatic document reading is not available right now; review the document by hand', { reason: r.code, notice: de.NOTICE_KEYS.unavailable });
    return r.engine;
  }

  /** Reads one applicant document that belongs to this connection. Returns the machine analysis and the review record; stores them encrypted on the connection. */
  async analyse(actor: string, conn: ConnRef, documentId: string, engine: de.DocumentEnginePort) {
    const doc = await this.prisma.providerApplicantDocument.findFirst({ where: { id: documentId, supersededAt: null } });
    const draft = doc ? await this.prisma.providerApplicantDraft.findUnique({ where: { id: doc.draftId } }) : null;
    // the same answer for "no such document" and "someone else's document": no existence leak across organisations
    if (!doc || !draft || draft.orgRef !== conn.orgRef) throw notFound('DOCUMENT_NOT_FOUND', 'This document is not part of this application');
    if (doc.scanVerdict !== 'CLEAN') throw conflict('DOCUMENT_NOT_SCANNED_CLEAN', 'Only a document that passed the security scan can be read');
    const bytes = await this.storage.get(doc.storageKey);
    if (sha256(bytes) !== doc.sha256) throw conflict('DOCUMENT_INTEGRITY_FAILED', 'The stored document does not match its recorded hash');
    let ocr: de.OcrResult;
    try { ocr = await engine.recognise({ bytes, mimeType: doc.mimeType, languages: de.LANGS }); }
    catch (e) { if (e instanceof de.EngineUnsupported) throw unprocessable('DOCUMENT_TYPE_NOT_READABLE', 'This file type cannot be read automatically; ask the applicant for a JPEG, PNG or PDF', { mimeType: doc.mimeType }); throw conflict('DOC_INTEL_ENGINE_FAILED', 'The document could not be read; review it by hand', { notice: de.NOTICE_KEYS.unavailable }); }
    const now = new Date();
    const analysis = de.analyseOcr(ocr, { inputSha256: doc.sha256, declaredKind: doc.taskKey, now, region: this.cfg.region });
    const review = de.openReview(analysis);
    const meta: DocIntelMeta = {
      documentId: doc.id, taskKey: doc.taskKey, sha256: doc.sha256, analysedBy: actor, analysedAt: now.toISOString(), retainUntil: new Date(now.getTime() + this.cfg.retentionDays * dayMs).toISOString(),
      engineId: ocr.engineId, engineVersion: ocr.engineVersion, mode: ocr.mode, region: this.cfg.region, languages: ocr.languages,
      route: analysis.route, quality: analysis.quality.verdict, kind: analysis.classification.kind, matchesDeclared: analysis.classification.matchesDeclared, reasons: analysis.reasons, missingRequired: analysis.missingRequired,
      reviewState: review.state, humanReviewed: false,
    };
    await this.save(conn, { meta, blobEnc: encryptField(JSON.stringify({ analysis, review })) });
    await this.audit(actor, 'document_read', conn.id, { documentId: doc.id, engine: ocr.engineId, mode: ocr.mode, route: analysis.route, quality: analysis.quality.verdict, kind: analysis.classification.kind, durationMs: ocr.durationMs });
    return this.present(meta, { analysis, review });
  }

  async get(conn: ConnRef, documentId: string) {
    const e = rec(conn.verification).docIntel?.docs?.[documentId]; if (!e) throw notFound('DOCUMENT_ANALYSIS_NOT_FOUND', 'This document has not been read yet');
    return this.present(e.meta, e.blobEnc ? (JSON.parse(decryptField(e.blobEnc)) as { analysis: de.EngineAnalysis; review: de.ReviewRecord }) : null);
  }

  /** A person confirms, corrects (value and reason required) or rejects the read. The machine value stays beside the correction. */
  async review(actor: string, conn: ConnRef, documentId: string, decisions: readonly de.ReviewDecision[]) {
    const e = rec(conn.verification).docIntel?.docs?.[documentId]; if (!e) throw notFound('DOCUMENT_ANALYSIS_NOT_FOUND', 'This document has not been read yet');
    if (!e.blobEnc) throw conflict('DOCUMENT_ANALYSIS_PURGED', 'The retention period ended; the read values were deleted. Read the document again');
    if (!decisions.length) throw unprocessable('REVIEW_DECISIONS_REQUIRED', 'Give at least one decision');
    const blob = JSON.parse(decryptField(e.blobEnc)) as { analysis: de.EngineAnalysis; review: de.ReviewRecord }; const now = new Date();
    let review: de.ReviewRecord;
    try { review = de.applyReview(blob.review, actor, decisions, now); } catch (err) { throw unprocessable('INVALID_REVIEW', String((err as Error).message).split(' ')[0] ?? 'INVALID_REVIEW'); }
    const meta: DocIntelMeta = { ...e.meta, reviewState: review.state, humanReviewed: review.humanReviewed, reviewedBy: actor, reviewedAt: now.toISOString() };
    await this.save(conn, { meta, blobEnc: encryptField(JSON.stringify({ analysis: blob.analysis, review })) });
    await this.audit(actor, 'document_review', conn.id, { documentId, state: review.state, corrections: decisions.filter((d) => d.action === 'CORRECT').length });
    return this.present(meta, { analysis: blob.analysis, review });
  }

  /** Connections with at least one read document waiting for a person. Metadata only (no values). */
  async queue() {
    const rows = await this.prisma.partnerConnection.findMany({ where: { verification: { path: ['docIntelPending'], equals: true } }, orderBy: { updatedAt: 'asc' }, take: 200 });
    return rows.map((r) => ({ connectionId: r.id, name: r.name, kind: r.kind, market: r.market, documents: Object.values(rec(r.verification).docIntel?.docs ?? {}).filter((d) => d.meta.reviewState === 'PENDING_REVIEW').map((d) => ({ documentId: d.meta.documentId, taskKey: d.meta.taskKey, route: d.meta.route, quality: d.meta.quality, kind: d.meta.kind, mode: d.meta.mode, analysedAt: d.meta.analysedAt })) }));
  }

  /** Retention: deletes the encrypted read values of every document past its retention date. The non-personal metadata stays as evidence. Idempotent. */
  async purgeExpired(now = new Date()): Promise<{ connections: number; documents: number }> {
    const rows = await this.prisma.partnerConnection.findMany({ where: { verification: { path: ['docIntelHasData'], equals: true } }, take: 500 });
    let connections = 0; let documents = 0;
    for (const r of rows) {
      const v = rec(r.verification); const docs = { ...(v.docIntel?.docs ?? {}) }; let changed = 0;
      for (const [id, d] of Object.entries(docs)) if (d.blobEnc && new Date(d.meta.retainUntil) <= now) { docs[id] = { meta: { ...d.meta, purgedAt: now.toISOString() }, blobEnc: null }; changed++; }
      if (!changed) continue;
      await this.write(r.id, v, docs); await this.audit('system', 'document_values_purged', r.id, { documents: changed }); connections++; documents += changed;
    }
    return { connections, documents };
  }

  /** Response shape: advisory only, explicit about what was not assessed. Values are shown with both the machine value and the reviewed value. */
  private present(meta: DocIntelMeta, blob: { analysis: de.EngineAnalysis; review: de.ReviewRecord } | null) {
    return {
      advisory: true as const, decisionRequired: true as const, humanVerificationRequired: true as const, statement: EXTRACTION_STATEMENT,
      notice: meta.mode === 'FIXTURE' ? de.NOTICE_KEYS.fixture : de.NOTICE_KEYS.extractionOnly, source: meta.mode, meta,
      ...(blob ? { analysis: blob.analysis, review: { state: blob.review.state, humanReviewed: blob.review.humanReviewed, fields: blob.review.fields.map((f) => ({ ...f, effectiveValue: de.effectiveValue(f) })), history: blob.review.history } } : { purged: true as const }),
    };
  }

  private async save(conn: ConnRef, entry: DocEntry) {
    const v = rec(conn.verification); const docs = { ...(v.docIntel?.docs ?? {}), [entry.meta.documentId]: entry };
    const last = { advisory: true, documentId: entry.meta.documentId, source: entry.meta.mode, route: entry.meta.route, quality: entry.meta.quality, kind: entry.meta.kind, reviewState: entry.meta.reviewState, analysedAt: entry.meta.analysedAt, ...EXTRACTION_STATEMENT };
    await this.write(conn.id, { ...v, documentIntelligence: last }, docs);
  }
  private async write(id: string, v: Rec, docs: Record<string, DocEntry>) {
    const pending = Object.values(docs).some((d) => d.blobEnc && d.meta.reviewState === 'PENDING_REVIEW'); const hasData = Object.values(docs).some((d) => d.blobEnc);
    await this.prisma.partnerConnection.update({ where: { id }, data: { verification: { ...v, docIntel: { docs }, docIntelPending: pending, docIntelHasData: hasData } as never } });
  }
  private audit(actor: string, action: string, id: string, metadata: object) { return this.prisma.auditLog.create({ data: { actor, action: `partner_onboarding.${action}`, resource: 'PartnerConnection', resourceId: id, metadata: metadata as never } }); }
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
