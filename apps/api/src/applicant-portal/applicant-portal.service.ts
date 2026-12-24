import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomInt } from 'node:crypto';
import { AuthUser } from '@kiorly/platform/common/auth';
import { ApiError, badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { sniff } from '../onboarding-import/onboarding-import-public';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { purgeDraftDocuments } from './applicant-retention';
import { applicantScannerFromEnv, ScannerUnavailableError } from './clamd-scanner';
import { inspectApplicantUpload, type UploadRefusal } from './applicant-upload-inspect';
import { APPLICANT_LIMITS, type ApplicantBucket } from './applicant-limits';
import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderApplicationsService } from '../provider-applications/provider-applications-public';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';
import { STORAGE, type StorageAdapter } from '@kiorly/platform/common/storage';
import { MODE_LETTERS, operatingModeOf, planFor, progressOf, setupProblems, validateAnswers, type Answers, type Plan, type Setup } from './applicant-questions';
import { applicantCorrectionReason, applicantRejectionFor, applicantTaskState, type ApplicantRejection } from './applicant-rejection';

const FLAG = 'kiorly.provider_applicant_portal';
/** The four platform languages (ar is the default; fr and es follow the language chain). */
const LOCALES = ['ar', 'en', 'fr', 'es'] as const;
/** The same switch for the `/me/provider-applications` routes (F-02), so both surfaces turn on and off together. */
export const APPLICANT_PORTAL_FLAG = FLAG;
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES: Record<string, string[]> = { pdf: ['application/pdf'], jpeg: ['image/jpeg'], png: ['image/png'], heic: ['image/heic', 'image/heif'] };
/** Assist codes: 8 characters without look-alikes, valid 30 minutes; an accepted grant lasts 24 hours unless revoked. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_TTL_MS = 30 * 60_000; const ASSIST_TTL_MS = 24 * 3600_000;
const ASSIST_ROLES = ['support', 'ops_admin', 'super_admin'];
/** Application statuses in which the applicant may still change answers and documents. */
const EDITABLE = ['DRAFT', 'AWAITING_SUBMISSION', 'AWAITING_DOCUMENTS', 'AWAITING_PROVIDER_ACTION'];
/** Document task statuses the applicant may (re)upload for. */
const UPLOADABLE_TASK = ['REQUIRED', 'SUBMITTED', 'REJECTED', 'EXPIRED', 'UNVERIFIED', 'INCONCLUSIVE', 'REVOKED'];

const REFUSAL_TEXT: Record<UploadRefusal, string> = { IMAGE_TOO_LARGE: 'This image is too large; use a smaller photo or scan', PDF_TOO_MANY_PAGES: 'This PDF has too many pages', ACTIVE_CONTENT: 'This PDF contains active content and cannot be accepted', POLYGLOT: 'This file contains content that is not allowed', MALFORMED: 'This file is not a valid document' };

type Access = { draft: Awaited<ReturnType<PrismaService['providerApplicantDraft']['findUniqueOrThrow']>>; role: 'OWNER' | 'ASSISTANT'; actor: string; onBehalfOf?: string; assistantName?: string };
type AppView = Awaited<ReturnType<ProviderApplicationsService['get']>>;

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
/** A verified Passport account: a verified e-mail or a phone number (Passport only issues phone claims after OTP). */
export const isVerifiedAccount = (u: Pick<AuthUser, 'emailVerified' | 'phone'>) => u.emailVerified === true || !!u.phone;

/**
 * OB-14 self-service applicant portal. The applicant (any verified Passport account) works on one application: setup, pack-driven questions with autosave,
 * scanned document uploads, submit, status, correction loop and withdrawal. Every change of the application itself goes through the OB-09 service (the
 * engine: compare-and-set, idempotency, audit, events); a task becomes VERIFIED only by a Kiorly person, never here. Assisted onboarding: a Kiorly support
 * person helps as themselves after the applicant shares a code (audited with onBehalfOf), never by signing in as the applicant.
 */
@Injectable()
export class ApplicantPortalService {
  /** The local scanner (ClamAV clamd; EICAR mock only outside production-like environments). `null` = none usable: every upload is refused. */
  private readonly scanner = applicantScannerFromEnv();
  /** Shared across API instances (Postgres); memory only when RATE_LIMIT_STORE=memory. */
  private readonly limiter: RateLimiter;
  constructor(
    private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly apps: ProviderApplicationsService,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    @Optional() @Inject(ProvidersService) private readonly providers?: ProvidersService,
  ) { this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never); }

  /** Abuse control per signed-in person (and per bucket): 429 RATE_LIMITED with Retry-After seconds. A refused hit is not counted. */
  async limit(sub: string, bucket: ApplicantBucket) {
    const { limit, windowMs } = APPLICANT_LIMITS[bucket];
    const r = await this.limiter.hit(`applicant:${bucket}:${sub}`, limit, windowMs);
    if (!r.ok) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec: r.retryAfterSec });
  }

  private async on(market = 'EG') { await this.flags.assertEnabled(FLAG, { market }); }
  private audit(a: Pick<Access, 'actor' | 'onBehalfOf'>, action: string, id: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor: a.actor, action: `applicant.${action}`, resource: 'ProviderApplicantDraft', resourceId: id, metadata: { ...metadata, ...(a.onBehalfOf ? { onBehalfOf: a.onBehalfOf } : {}) } as Prisma.InputJsonValue } }).catch(() => undefined);
  }

  // ───────────────────────── access ─────────────────────────

  /** The owner, or an assistant with a live grant for this draft (X-Kiorly-Assist). Anyone else: 404 (never reveal another applicant's draft). */
  async access(u: AuthUser, draftId: string, assistId?: string): Promise<Access> {
    const draft = await this.prisma.providerApplicantDraft.findUnique({ where: { id: draftId } });
    if (!draft || draft.closedAt) throw notFound('APPLICANT_DRAFT_NOT_FOUND', 'Application not found');
    if (draft.sub === u.sub && !assistId) return { draft, role: 'OWNER', actor: u.sub };
    if (assistId && u.roles.some((r) => ASSIST_ROLES.includes(r))) {
      const g = await this.prisma.providerApplicantAssist.findUnique({ where: { id: assistId } });
      if (g && g.draftId === draftId && g.assistantSub === u.sub && !g.revokedAt && g.expiresAt && g.expiresAt > new Date()) return { draft, role: 'ASSISTANT', actor: u.sub, onBehalfOf: draft.sub, assistantName: g.assistantName ?? undefined };
    }
    throw notFound('APPLICANT_DRAFT_NOT_FOUND', 'Application not found');
  }
  private ownerOnly(a: Access) { if (a.role !== 'OWNER') throw forbidden('ASSISTANT_NOT_ALLOWED', 'Only the applicant can do this'); }

  // ───────────────────────── draft: start, autosave ─────────────────────────

  /** The applicant's open application (or nothing yet), with everything the portal shows. */
  async me(u: AuthUser) {
    const draft = await this.prisma.providerApplicantDraft.findFirst({ where: { sub: u.sub, closedAt: null }, orderBy: { createdAt: 'desc' } });
    return { account: { verified: isVerifiedAccount(u), email: u.email ?? null, hasPhone: !!u.phone, name: u.name ?? null }, draft: draft ? await this.view({ draft, role: 'OWNER', actor: u.sub }, u) : null };
  }

  /** Start (or return) the applicant's one open draft. Idempotent: a second start returns the same draft. */
  async start(u: AuthUser, locale?: string) {
    await this.on();
    const open = await this.prisma.providerApplicantDraft.findFirst({ where: { sub: u.sub, closedAt: null } });
    if (open) return this.view({ draft: open, role: 'OWNER', actor: u.sub }, u);
    const id = newId('pad');
    const draft = await this.prisma.providerApplicantDraft.create({ data: { id, sub: u.sub, orgRef: `kxo_${id.slice(4)}`, locale: (LOCALES as readonly string[]).includes(String(locale)) ? String(locale) : 'ar' } });
    await this.audit({ actor: u.sub }, 'started', id);
    return this.view({ draft, role: 'OWNER', actor: u.sub }, u);
  }

  private setupOf(d: { setup: unknown }): Setup { return (d.setup ?? {}) as Setup; }
  private answersOf(d: { answers: unknown }): Answers { return (d.answers ?? {}) as Answers; }
  private safePlan(s: Setup): Plan { try { return planFor(s); } catch { return { questions: [], documents: [], credentials: [], policyVersion: '' }; } }

  /** Autosave (compare-and-set on `version`). Setup is locked once the application exists; answers are validated partially (required only at submit). */
  async save(u: AuthUser, draftId: string, b: { version: number; setup?: Setup; answers?: Answers; locale?: string }, assistId?: string) {
    const a = await this.access(u, draftId, assistId);
    await this.on(this.setupOf(a.draft).market);
    if (!Number.isInteger(b.version)) throw badRequest('VERSION_REQUIRED', 'Send the version you edited');
    let setup = this.setupOf(a.draft);
    if (b.setup) {
      if (a.draft.applicationId) throw conflict('SETUP_LOCKED', 'The type of provider, market, services and mode are fixed once the application is created; withdraw it to start a different one');
      if (a.role !== 'OWNER') throw forbidden('ASSISTANT_NOT_ALLOWED', 'Only the applicant can choose what they apply for');
      setup = this.cleanSetup(b.setup);
      const complete = !!(setup.market && setup.providerType && setup.organizationType && setup.verticals?.length && setup.mode);
      const probs = complete ? setupProblems(setup) : [];
      if (probs.length) throw badRequest('SETUP_INVALID', 'These choices do not fit together', { fields: probs });
      if (!setupProblems(setup).length) { try { planFor(setup); } catch (e) { throw unprocessable((e as { code?: string }).code === 'UNKNOWN_MARKET' ? 'MARKET_NOT_SUPPORTED' : 'SETUP_NOT_SUPPORTED', 'This combination is not offered in this market yet'); } }
    }
    const plan = this.safePlan(setup);
    let answers = { ...this.answersOf(a.draft) };
    if (b.answers) {
      const incoming = Object.fromEntries(Object.entries(b.answers).map(([k, v]) => [k, typeof v === 'string' ? v.trim().slice(0, 200) : v]));
      const errs = validateAnswers(plan, incoming, { partial: true }).filter((e) => Object.prototype.hasOwnProperty.call(incoming, e.key));
      if (errs.length) throw badRequest('ANSWERS_INVALID', 'Some answers need a fix', { errors: errs });
      answers = { ...answers, ...incoming };
    }
    // a changed setup drops answers to questions that are no longer asked (never ask, never keep, what the pack no longer requires)
    const asked = new Set(plan.questions.map((q) => q.key));
    answers = Object.fromEntries(Object.entries(answers).filter(([k, v]) => asked.has(k) && v !== '' && v !== undefined));
    const r = await this.prisma.providerApplicantDraft.updateMany({ where: { id: draftId, version: b.version }, data: { setup: setup as Prisma.InputJsonValue, answers: answers as Prisma.InputJsonValue, version: { increment: 1 }, ...((LOCALES as readonly string[]).includes(String(b.locale)) ? { locale: b.locale } : {}) } });
    if (!r.count) {
      const cur = await this.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { id: draftId } });
      throw conflict('VERSION_CONFLICT', 'This application changed in another window; your view was refreshed', { draft: await this.view({ ...a, draft: cur }, u) });
    }
    await this.audit(a, 'saved', draftId, { setup: !!b.setup, answered: Object.keys(b.answers ?? {}) });
    return this.view({ ...a, draft: await this.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { id: draftId } }) }, u);
  }

  private cleanSetup(s: Setup): Setup {
    const out: Setup = {};
    if (typeof s.market === 'string' && /^[A-Za-z]{2}$/.test(s.market)) out.market = s.market.toUpperCase();
    if (s.providerType === 'PROFESSIONAL' || s.providerType === 'ORGANISATION') out.providerType = s.providerType;
    if (typeof s.organizationType === 'string') out.organizationType = s.organizationType;
    if (Array.isArray(s.verticals)) out.verticals = [...new Set(s.verticals.map(String))].slice(0, 7) as Setup['verticals'];
    if (typeof s.mode === 'string' && (MODE_LETTERS as readonly string[]).includes(s.mode)) out.mode = s.mode;
    return out;
  }

  // ───────────────────────── the application (OB-09) ─────────────────────────

  /** Create the OB-09 application from a complete setup. Needs a verified Passport account. Idempotent per draft and setup. */
  async createApplication(u: AuthUser, draftId: string) {
    const a = await this.access(u, draftId); this.ownerOnly(a);
    const s = this.setupOf(a.draft);
    await this.on(s.market);
    if (!isVerifiedAccount(u)) throw forbidden('ACCOUNT_NOT_VERIFIED', 'Verify your e-mail or phone number in your Kiorly account first');
    if (a.draft.applicationId) return this.view(a, u);
    const probs = setupProblems(s);
    if (probs.length) throw badRequest('SETUP_INCOMPLETE', 'Finish choosing what you apply for', { fields: probs });
    const key = `applicant:${draftId}:${sha(JSON.stringify(s)).slice(0, 16)}`;
    const app = (await this.apps.create(u.sub, key, { orgRef: a.draft.orgRef, market: s.market, verticals: s.verticals, organizationType: s.organizationType, operatingMode: operatingModeOf(s.mode!) })).application;
    await this.prisma.providerApplicantDraft.update({ where: { id: draftId }, data: { applicationId: app.applicationId } });
    await this.audit(a, 'application_created', draftId, { applicationId: app.applicationId });
    return this.view({ ...a, draft: await this.prisma.providerApplicantDraft.findUniqueOrThrow({ where: { id: draftId } }) }, u);
  }

  private async application(d: { applicationId: string | null }): Promise<AppView | null> { return d.applicationId ? this.apps.get(d.applicationId) : null; }

  /** Upload one document for a document task: type sniffed from the bytes, size checked, scanned; only a CLEAN file is stored (encrypted) and attached. */
  async upload(u: AuthUser, draftId: string, b: { taskKey: string; fileName: string; mimeType: string; contentBase64: string }, assistId?: string) {
    const a = await this.access(u, draftId, assistId);
    await this.on(this.setupOf(a.draft).market);
    const app = await this.application(a.draft);
    if (!app) throw conflict('APPLICATION_NOT_CREATED', 'Finish the first steps before uploading documents');
    if (!EDITABLE.includes(app.status)) throw conflict('APPLICATION_LOCKED', 'Documents cannot be changed at this stage', { status: app.status });
    const task = app.tasks.find((t) => t.taskKey === b.taskKey);
    if (!task || task.kind !== 'DOCUMENT') throw notFound('DOCUMENT_NOT_REQUESTED', 'This document is not part of your application');
    if (!UPLOADABLE_TASK.includes(task.status)) throw conflict('DOCUMENT_LOCKED', 'This document is being reviewed or was accepted', { status: task.status });
    if (typeof b.contentBase64 !== 'string') throw badRequest('INVALID_CONTENT', 'The file could not be read');
    // Size-check BEFORE charset regex / Base64 decode: a 7 MB string + /^…+$/ blows up as 500 under CI heap pressure.
    const b64 = b.contentBase64.replace(/\s+/g, '');
    if (b64.length > Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4) throw new ApiError(413, 'FILE_TOO_LARGE', 'Files can be up to 5 MB', { maxBytes: MAX_DOCUMENT_BYTES });
    if (!/^[A-Za-z0-9+/=]+$/.test(b64)) throw badRequest('INVALID_CONTENT', 'The file could not be read');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) throw badRequest('FILE_EMPTY', 'The file is empty');
    if (buf.length > MAX_DOCUMENT_BYTES) throw new ApiError(413, 'FILE_TOO_LARGE', 'Files can be up to 5 MB', { maxBytes: MAX_DOCUMENT_BYTES });
    const type = sniff(buf);
    const mimes = ALLOWED_TYPES[type];
    if (!mimes) throw new ApiError(415, 'FILE_TYPE_NOT_ALLOWED', 'Upload a PDF, JPEG, PNG or HEIC file', { detected: type });
    if (b.mimeType && !mimes.includes(String(b.mimeType).toLowerCase())) throw new ApiError(415, 'FILE_TYPE_MISMATCH', 'The file is not what its name or type says');
    const refusal = inspectApplicantUpload(buf, type);
    if (refusal) throw new ApiError(refusal === 'IMAGE_TOO_LARGE' || refusal === 'PDF_TOO_MANY_PAGES' ? 413 : 422, `FILE_${refusal}`, REFUSAL_TEXT[refusal], { reason: refusal });
    await this.scanOrRefuse(a.actor, b.fileName, buf);
    const id = newId('pdoc'); const storageKey = `applicant/${draftId}/${id}`;
    await this.storage.put(storageKey, buf);
    const sha256 = sha(buf);
    await this.prisma.$transaction([
      this.prisma.providerApplicantDocument.updateMany({ where: { draftId, taskKey: b.taskKey, supersededAt: null }, data: { supersededAt: new Date() } }),
      this.prisma.providerApplicantDocument.create({ data: { id, draftId, taskKey: b.taskKey, storageKey, fileName: String(b.fileName ?? 'document').replace(/[\\/\0]/g, '_').slice(0, 120), mimeType: mimes[0], sizeBytes: buf.length, sha256, scanVerdict: 'CLEAN', uploadedBy: a.actor, ...(a.onBehalfOf ? { onBehalfOf: a.onBehalfOf } : {}) } }),
    ]);
    await this.apps.attachEvidence(a.actor, app.applicationId, b.taskKey, id, `doc:${id}`);
    await this.audit(a, 'document_uploaded', draftId, { taskKey: b.taskKey, documentId: id, sizeBytes: buf.length, type });
    return this.view(a, u);
  }

  /**
   * Malware scan, fail closed. Order: the provider-agnostic `malware_scan` port when KX_WIRE_MALWARE=true (an approved external engine), else the local
   * scanner (ClamAV clamd; the EICAR mock only outside production-like environments). Nothing is stored unless the verdict is CLEAN.
   */
  private async scanOrRefuse(actor: string, fileName: string, buf: Buffer) {
    const unavailable = () => new ApiError(503, 'SCAN_UNAVAILABLE', 'The upload scanner is not available; nothing was stored');
    let verdict = 'ERROR';
    if (process.env.KX_WIRE_MALWARE === 'true') {
      if (!this.providers) throw unavailable();
      try {
        const port = await this.providers.port<never>('malware_scan', { tenantId: 'platform', actor }) as unknown as { scan(x: { filename: string; sizeBytes: number; sha256: string; bytes: Buffer }): Promise<{ value: { verdict: string } }> };
        verdict = (await port.scan({ filename: String(fileName ?? 'document').replace(/[\\/\0]/g, '_').slice(0, 120), sizeBytes: buf.length, sha256: sha(buf), bytes: buf })).value.verdict;
      } catch { throw unavailable(); }
    } else {
      if (!this.scanner) throw unavailable();
      try { verdict = (await this.scanner.scan(buf)).clean ? 'CLEAN' : 'INFECTED'; } catch (e) {
        if (!(e instanceof ScannerUnavailableError)) await this.audit({ actor }, 'scan_error', 'scanner', { kind: 'unexpected' });
        throw unavailable();
      }
    }
    if (verdict === 'INFECTED') throw unprocessable('FILE_REJECTED_BY_SCAN', 'This file was rejected by the security scan; nothing was stored');
    if (verdict !== 'CLEAN') throw unavailable();
  }

  /** The applicant (or the assistant) reads back one of their own uploads. */
  async document(u: AuthUser, draftId: string, docId: string, assistId?: string) {
    await this.access(u, draftId, assistId);
    const d = await this.prisma.providerApplicantDocument.findUnique({ where: { id: docId } });
    if (!d || d.draftId !== draftId) throw notFound('DOCUMENT_NOT_FOUND', 'Document not found');
    return { bytes: await this.storage.get(d.storageKey), mimeType: d.mimeType, fileName: d.fileName };
  }

  private submittable(app: AppView, plan: Plan, answers: Answers, docs: string[]) {
    const errors = validateAnswers(plan, answers);
    const missingDocuments = plan.documents.filter((d) => d.required && !docs.includes(d.key)).map((d) => d.key);
    return { errors, missingDocuments, ok: !errors.length && !missingDocuments.length && ['DRAFT', 'AWAITING_SUBMISSION'].includes(app.status) };
  }

  /** Submit, with the applicant's declaration. Only the applicant (never an assistant). Everything required must be answered and uploaded. */
  async submit(u: AuthUser, draftId: string, b: { declaration?: boolean }) {
    const a = await this.access(u, draftId); this.ownerOnly(a);
    await this.on(this.setupOf(a.draft).market);
    if (b.declaration !== true) throw badRequest('DECLARATION_REQUIRED', 'Confirm that the information is true and complete');
    const app = await this.application(a.draft);
    if (!app) throw conflict('APPLICATION_NOT_CREATED', 'Finish the first steps first');
    const docs = await this.currentDocs(draftId);
    const s = this.submittable(app, this.safePlan(this.setupOf(a.draft)), this.answersOf(a.draft), docs.map((d) => d.taskKey));
    if (!['DRAFT', 'AWAITING_SUBMISSION'].includes(app.status)) throw conflict('ALREADY_SUBMITTED', 'This application was already submitted', { status: app.status });
    if (!s.ok) throw unprocessable('APPLICATION_INCOMPLETE', 'Some answers or documents are missing', { errors: s.errors, missingDocuments: s.missingDocuments });
    await this.apps.submit(u.sub, app.applicationId, `submit:${app.applicationId}`);
    await this.audit(a, 'submitted', draftId, { applicationId: app.applicationId, declaration: true });
    return this.view(a, u);
  }

  /** Correction loop: after Kiorly asked for changes (AWAITING_PROVIDER_ACTION), every document that needed replacing is uploaded again: send it back. */
  async resubmit(u: AuthUser, draftId: string) {
    const a = await this.access(u, draftId); this.ownerOnly(a);
    await this.on(this.setupOf(a.draft).market);
    const app = await this.application(a.draft);
    if (!app || app.status !== 'AWAITING_PROVIDER_ACTION') throw conflict('NOTHING_TO_RESUBMIT', 'Kiorly has not asked for changes');
    const open = app.tasks.filter((t) => t.kind === 'DOCUMENT' && t.required && ['REQUIRED', 'REJECTED', 'EXPIRED', 'UNVERIFIED', 'INCONCLUSIVE', 'REVOKED'].includes(t.status)).map((t) => t.taskKey);
    if (open.length) throw unprocessable('CORRECTIONS_MISSING', 'Upload the documents Kiorly asked for first', { missingDocuments: open });
    await this.apps.command(u.sub, app.applicationId, { type: 'TRANSITION', to: 'DOCUMENTS_PROCESSING', reason: 'applicant resubmitted corrections' }, `resubmit:${app.applicationId}:${app.revision}`);
    await this.audit(a, 'resubmitted', draftId, { applicationId: app.applicationId });
    return this.view(a, u);
  }

  /** Withdraw (applicant only, confirmed). The draft closes; a new application can start later. */
  async withdraw(u: AuthUser, draftId: string, b: { confirm?: boolean }) {
    const a = await this.access(u, draftId); this.ownerOnly(a);
    if (b.confirm !== true) throw badRequest('CONFIRM_REQUIRED', 'Confirm that you want to withdraw');
    const app = await this.application(a.draft);
    if (app && !['REJECTED', 'WITHDRAWN', 'EXPIRED', 'ACTIVATED'].includes(app.status)) await this.apps.command(u.sub, app.applicationId, { type: 'TRANSITION', to: 'WITHDRAWN', reason: 'withdrawn by the applicant' }, `withdraw:${app.applicationId}`);
    await this.prisma.providerApplicantDraft.update({ where: { id: draftId }, data: { closedAt: new Date() } });
    await this.prisma.providerApplicantAssist.updateMany({ where: { draftId, revokedAt: null }, data: { revokedAt: new Date() } });
    const documents = await purgeDraftDocuments(this.prisma, this.storage, draftId); // withdrawal deletes what the applicant uploaded
    await this.audit(a, 'withdrawn', draftId, { applicationId: app?.applicationId ?? null, documentsDeleted: documents });
    return { withdrawn: true };
  }

  // ───────────────────────── assisted onboarding (no impersonation) ─────────────────────────

  async createAssistCode(u: AuthUser, draftId: string) {
    const a = await this.access(u, draftId); this.ownerOnly(a);
    await this.on(this.setupOf(a.draft).market);
    const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const g = await this.prisma.providerApplicantAssist.create({ data: { id: newId('pas'), draftId, codeHash: sha(`assist|${code}`), codeExpiresAt: new Date(Date.now() + CODE_TTL_MS) } });
    await this.audit(a, 'assist_code_issued', draftId, { assistId: g.id });
    return { assistId: g.id, code, codeExpiresAt: g.codeExpiresAt }; // shown once to the applicant, who reads it to the support person
  }
  /** A Kiorly support person redeems a code the applicant gave them (one use, 30 minutes). They then act as themselves for 24 hours. */
  async redeemAssistCode(u: AuthUser, code: string) {
    if (!u.roles.some((r) => ASSIST_ROLES.includes(r))) throw forbidden('NOT_SUPPORT_STAFF', 'Only Kiorly support can help an applicant');
    const g = await this.prisma.providerApplicantAssist.findUnique({ where: { codeHash: sha(`assist|${String(code ?? '').trim().toUpperCase()}`) } });
    if (!g || g.revokedAt || g.acceptedAt || g.codeExpiresAt < new Date()) throw notFound('ASSIST_CODE_INVALID', 'This code is not valid or has expired');
    const upd = await this.prisma.providerApplicantAssist.updateMany({ where: { id: g.id, acceptedAt: null }, data: { assistantSub: u.sub, assistantName: (u.name ?? 'Kiorly support').slice(0, 80), acceptedAt: new Date(), expiresAt: new Date(Date.now() + ASSIST_TTL_MS) } });
    if (!upd.count) throw notFound('ASSIST_CODE_INVALID', 'This code is not valid or has expired');
    await this.audit({ actor: u.sub }, 'assist_started', g.draftId, { assistId: g.id });
    return { assistId: g.id, draftId: g.draftId, expiresAt: new Date(Date.now() + ASSIST_TTL_MS) };
  }
  async revokeAssist(u: AuthUser, draftId: string, assistId: string) {
    const a = await this.access(u, draftId); this.ownerOnly(a);
    const r = await this.prisma.providerApplicantAssist.updateMany({ where: { id: assistId, draftId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw notFound('ASSIST_NOT_FOUND', 'Nothing to stop');
    await this.audit(a, 'assist_revoked', draftId, { assistId });
    return this.view(a, u);
  }
  /** Support staff: the applications they are currently helping. */
  async myAssists(u: AuthUser) {
    const gs = await this.prisma.providerApplicantAssist.findMany({ where: { assistantSub: u.sub, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { acceptedAt: 'desc' } });
    return gs.map((g) => ({ assistId: g.id, draftId: g.draftId, expiresAt: g.expiresAt }));
  }

  // ───────────────────────── the view ─────────────────────────

  private currentDocs(draftId: string) { return this.prisma.providerApplicantDocument.findMany({ where: { draftId, supersededAt: null }, orderBy: { createdAt: 'desc' } }); }

  /** Latest reason Kiorly gave when it asked for changes (from the application's history; reasons are written by ops for the applicant). */
  private async correctionReason(applicationId: string): Promise<string | null> {
    const row = await this.prisma.providerApplication.findUnique({ where: { id: applicationId }, select: { record: true } });
    const h = ((row?.record as { history?: { kind: string; to?: string; note?: string }[] } | null)?.history ?? []).filter((e) => e.kind === 'APPLICATION' && e.to === 'AWAITING_PROVIDER_ACTION');
    return h.length ? applicantCorrectionReason(h[h.length - 1].note) : null;
  }
  /** D-67: the public-safe rejection explanation (reason code + unmet mandatory requirements) read from the stored engine record. */
  private async rejection(applicationId: string): Promise<ApplicantRejection | null> {
    const row = await this.prisma.providerApplication.findUnique({ where: { id: applicationId }, select: { record: true } });
    return applicantRejectionFor(row?.record as never);
  }
  private async timeline(applicationId: string) {
    const row = await this.prisma.providerApplication.findUnique({ where: { id: applicationId }, select: { record: true } });
    return ((row?.record as { history?: { kind: string; at: string; to?: string }[] } | null)?.history ?? []).filter((e) => e.kind === 'APPLICATION' && e.to).map((e) => ({ at: e.at, status: e.to }));
  }

  async view(a: Access, u?: AuthUser) {
    const d = a.draft; const setup = this.setupOf(d); const answers = this.answersOf(d);
    const plan = this.safePlan(setup);
    const app = await this.application(d);
    const docs = await this.currentDocs(d.id);
    const assists = a.role === 'OWNER' ? await this.prisma.providerApplicantAssist.findMany({ where: { draftId: d.id, revokedAt: null, acceptedAt: { not: null }, expiresAt: { gt: new Date() } } }) : [];
    const tasks = app?.tasks ?? [];
    const documents = plan.documents.map((p) => {
      const t = tasks.find((x) => x.taskKey === p.key);
      const doc = docs.find((x) => x.taskKey === p.key);
      return { key: p.key, kind: p.kind, required: p.required, evidenceOnly: p.evidenceOnly, state: t ? applicantTaskState({ kind: 'DOCUMENT', status: t.status, evidenceRefs: t.evidenceRefs }) : doc ? 'UPLOADED' : 'MISSING', canUpload: !!app && EDITABLE.includes(app.status) && (!t || UPLOADABLE_TASK.includes(t.status)), file: doc ? { id: doc.id, name: doc.fileName, sizeBytes: doc.sizeBytes, uploadedAt: doc.createdAt, byAssistant: !!doc.onBehalfOf } : null };
    });
    const credentials = tasks.filter((t) => t.kind === 'CREDENTIAL').map((t) => ({ key: t.taskKey, state: applicantTaskState({ kind: 'CREDENTIAL', status: t.status, evidenceRefs: t.evidenceRefs }), dependsOn: t.dependsOn }));
    const progress = progressOf({ verified: u ? isVerifiedAccount(u) : true, setup, answers, plan, documentsWithEvidence: documents.filter((x) => x.state !== 'MISSING' && x.state !== 'NEEDS_REPLACEMENT' && x.state !== 'EXPIRED').map((x) => x.key), submitted: !!app && !['DRAFT', 'AWAITING_SUBMISSION'].includes(app.status) });
    const needsFromYou = app ? documents.filter((x) => x.required && ['MISSING', 'NEEDS_REPLACEMENT', 'EXPIRED'].includes(x.state)).map((x) => x.key) : [];
    return {
      draftId: d.id, version: d.version, role: a.role, ...(a.assistantName ? { assistantName: a.assistantName } : {}),
      setup, answers, plan: { questions: plan.questions, documents: plan.documents.map((x) => x.key), policyVersion: plan.policyVersion },
      application: app ? { applicationId: app.applicationId, status: app.status, verificationMode: app.verificationMode, createdAt: app.createdAt, updatedAt: app.updatedAt, expiresAt: app.expiresAt } : null,
      editable: !app || EDITABLE.includes(app.status),
      documents, credentials, progress, needsFromYou,
      correctionReason: app?.status === 'AWAITING_PROVIDER_ACTION' ? await this.correctionReason(app.applicationId) : null,
      rejection: app?.status === 'REJECTED' ? await this.rejection(app.applicationId) : null,
      timeline: app ? await this.timeline(app.applicationId) : [],
      assistants: assists.map((g) => ({ assistId: g.id, name: g.assistantName, until: g.expiresAt })),
      maxDocumentBytes: MAX_DOCUMENT_BYTES,
    };
  }
}
