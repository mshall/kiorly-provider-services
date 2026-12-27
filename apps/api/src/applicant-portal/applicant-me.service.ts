import { Injectable } from '@nestjs/common';
import { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderApplicationsService } from '../provider-applications/provider-applications-public';
import { APPLICANT_PORTAL_FLAG, ApplicantPortalService } from './applicant-portal.service';

type AppView = Awaited<ReturnType<ProviderApplicationsService['get']>>;
export interface UploadBody { taskKey: string; fileName: string; mimeType: string; contentBase64: string }

/**
 * F-02: the applicant routes the Business mobile onboarding client calls (`/me/provider-applications...`), served by Provider Services (the OB-14 owner).
 * This is a thin adapter: ownership comes from the applicant draft of the signed-in person (never from the request), and every change goes through the
 * existing applicant portal and OB-09 application services (engine, scan, audit). It owns no data and adds no table. A foreign, unknown or closed
 * application answers the same 404 as the portal, so ids cannot be probed. The same flag as the portal (`kiorly.provider_applicant_portal`) switches it.
 */
@Injectable()
export class ApplicantMeService {
  constructor(
    private readonly prisma: PrismaService, private readonly flags: FlagsService,
    private readonly apps: ProviderApplicationsService, private readonly portal: ApplicantPortalService,
  ) {}

  private on(market = 'EG') { return this.flags.assertEnabled(APPLICANT_PORTAL_FLAG, { market }); }

  /** The application of one of this person's open drafts, or 404. */
  private async owned(u: AuthUser, applicationId: string) {
    const draft = applicationId ? await this.prisma.providerApplicantDraft.findFirst({ where: { sub: u.sub, applicationId, closedAt: null } }) : null;
    if (!draft) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
    const app = await this.apps.get(applicationId);
    await this.on(app.market);
    return { draft, app };
  }

  /** Every application this person created through the portal (newest first), including withdrawn ones. */
  async list(u: AuthUser): Promise<{ applications: AppView[] }> {
    await this.on();
    const drafts = await this.prisma.providerApplicantDraft.findMany({ where: { sub: u.sub, applicationId: { not: null } }, orderBy: { createdAt: 'desc' }, take: 50 });
    const applications: AppView[] = [];
    for (const d of drafts) applications.push(await this.apps.get(d.applicationId as string));
    return { applications };
  }

  /** Activation gates with the client's field name `blockingReasons` (the engine's `blockedBy`, same codes). */
  async gates(u: AuthUser, applicationId: string) {
    const { app } = await this.owned(u, applicationId);
    const a = await this.apps.activation(app.applicationId);
    return { gates: a.gates.map((g) => ({ gate: g.gate, scope: g.scope, open: g.open, evaluatedAt: g.evaluatedAt, blockingReasons: g.blockedBy })) };
  }

  /**
   * Upload one document (JSON, base64; the portal checks type, size, scan and stores it). Returns the evidence reference the client then attaches.
   * The portal already attaches it to the task, so the follow-up `evidence` call is an idempotent no-op for the same reference.
   */
  async upload(u: AuthUser, applicationId: string, b: UploadBody) {
    const { draft } = await this.owned(u, applicationId);
    await this.portal.upload(u, draft.id, b);
    const doc = await this.prisma.providerApplicantDocument.findFirst({ where: { draftId: draft.id, taskKey: b.taskKey, supersededAt: null }, orderBy: { createdAt: 'desc' } });
    return { evidenceRef: doc?.id ?? null };
  }

  /**
   * Attach evidence to a task. Only a reference of one of the applicant's own current uploads for that task is accepted (an arbitrary reference could point at
   * someone else's file). Attaching a reference the task already holds returns the application unchanged.
   */
  async attachEvidence(u: AuthUser, applicationId: string, taskKey: string, evidenceRef: string, key?: string) {
    const { draft, app } = await this.owned(u, applicationId);
    const ref = typeof evidenceRef === 'string' ? evidenceRef.trim() : '';
    if (!ref) throw badRequest('EVIDENCE_REQUIRED', 'evidenceRef is required');
    const doc = await this.prisma.providerApplicantDocument.findFirst({ where: { id: ref, draftId: draft.id, taskKey, supersededAt: null } });
    if (!doc) throw notFound('EVIDENCE_NOT_FOUND', 'This file was not found for this task');
    if (app.tasks.find((t) => t.taskKey === taskKey)?.evidenceRefs.includes(ref)) return app;
    return this.apps.attachEvidence(u.sub, applicationId, taskKey, ref, key, 'PARTNER');
  }
}
