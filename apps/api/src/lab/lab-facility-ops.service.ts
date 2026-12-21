import { Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden, notFound, unavailable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { PartnerHttpError, PartnerTransientError } from '@kiorly/platform/common/partner-http';
import { PartnerRouting } from '@kiorly/platform/partners/partners-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { LabClient } from './lab.client';

export const FACILITY_ACTIONS = ['APPROVE', 'REJECT', 'SUSPEND', 'REINSTATE', 'REVOKE'] as const;
type Action = (typeof FACILITY_ACTIONS)[number];
const FLAG = 'lab.kiorly_bookings';

/**
 * Operations decide a lab facility's verification through the Lab (ADR-087): the decision lives in Kiorly Lab, Kiorly never edits the facility record itself. Maker-checker here:
 * one ops user proposes, a DIFFERENT ops user confirms, and only then do both identities go to the Lab as reviewerRef and approverRef (the Lab refuses the same person twice and
 * refuses a reviewer who submitted the evidence). Nothing changes in Kiorly until the Lab answers and posts the new state back through the facility feed.
 */
@Injectable()
export class LabFacilityOpsService {
  constructor(private readonly prisma: PrismaService, private readonly client: LabClient, private readonly routing: PartnerRouting) {}
  private readonly lister = async (registrationId: string) => [...new Set((await this.client.tests({}, registrationId)).data.items.map((t) => t.labId))];

  async propose(actor: string, labId: string, b: { action?: string; note?: string }) {
    if (!(FACILITY_ACTIONS as readonly string[]).includes(b.action ?? '')) throw badRequest('INVALID_ACTION', `action must be one of ${FACILITY_ACTIONS.join(', ')}`);
    const action = b.action as Action;
    if (!(await this.prisma.labFacilityRecord.findUnique({ where: { labId } }))) throw notFound('FACILITY_NOT_FOUND', 'No facility record for this lab');
    if (action !== 'APPROVE' && !(b.note?.trim().length)) throw badRequest('NOTE_REQUIRED', 'a reason is required for this decision');
    if (await this.prisma.labFacilityDecisionRequest.findFirst({ where: { labId, status: 'PENDING' } })) throw conflict('PROPOSAL_PENDING', 'This lab already has a pending decision proposal');
    const row = await this.prisma.labFacilityDecisionRequest.create({ data: { id: newId('kx_lfd'), labId, action, note: b.note?.trim().slice(0, 500) || null, proposedBy: actor } });
    await this.prisma.auditLog.create({ data: { actor, action: 'lab.facility_decision_proposed', resource: 'LabFacilityDecisionRequest', resourceId: row.id, metadata: { labId, action } } });
    return this.view(row);
  }

  async list(status?: string) { return (await this.prisma.labFacilityDecisionRequest.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 100 })).map((r) => this.view(r)); }

  async cancel(actor: string, id: string) {
    const r = await this.prisma.labFacilityDecisionRequest.findUnique({ where: { id } });
    if (!r) throw notFound('PROPOSAL_NOT_FOUND', 'Proposal not found');
    if (r.status !== 'PENDING') throw conflict('PROPOSAL_NOT_PENDING', `Proposal is ${r.status}`);
    const row = await this.prisma.labFacilityDecisionRequest.update({ where: { id }, data: { status: 'CANCELLED', decidedBy: actor, decidedAt: new Date() } });
    return this.view(row);
  }

  async confirm(actor: string, id: string) {
    const r = await this.prisma.labFacilityDecisionRequest.findUnique({ where: { id } });
    if (!r) throw notFound('PROPOSAL_NOT_FOUND', 'Proposal not found');
    if (r.status !== 'PENDING') throw conflict('PROPOSAL_NOT_PENDING', `Proposal is ${r.status}`);
    if (r.proposedBy === actor) throw forbidden('SECOND_PERSON_REQUIRED', 'A different operations user must confirm this decision');
    const claimed = await this.prisma.labFacilityDecisionRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'SENT', decidedBy: actor, decidedAt: new Date() } }); // one confirmation wins
    if (!claimed.count) throw conflict('PROPOSAL_NOT_PENDING', 'Proposal was just decided');
    const reg = await this.routing.resolve('LAB', FLAG, r.labId, undefined, this.lister).catch(() => null);
    try {
      const { data } = await this.client.facilityDecision({ labId: null, action: r.action, reviewerRef: r.proposedBy, ...(r.action === 'APPROVE' ? { approverRef: actor } : {}), ...(r.note ? { note: r.note } : {}) }, reg?.id ?? null);
      const row = await this.prisma.labFacilityDecisionRequest.update({ where: { id }, data: { labAnswer: String((data as { state?: string })?.state ?? 'OK').slice(0, 60) } });
      await this.prisma.auditLog.create({ data: { actor, action: 'lab.facility_decision_sent', resource: 'LabFacilityDecisionRequest', resourceId: id, metadata: { labId: r.labId, action: r.action, proposedBy: r.proposedBy, state: row.labAnswer } } });
      return this.view(row);
    } catch (e) {
      if (e instanceof PartnerHttpError) { // the Lab's own rules refused it (evidence incomplete, illegal transition, submitter cannot review): final, proposer may propose again
        const row = await this.prisma.labFacilityDecisionRequest.update({ where: { id }, data: { status: 'REFUSED', labAnswer: String(e.code ?? `HTTP_${e.status}`).slice(0, 60) } });
        return this.view(row);
      }
      await this.prisma.labFacilityDecisionRequest.updateMany({ where: { id }, data: { status: 'PENDING', decidedBy: null, decidedAt: null } }); // nothing reached the Lab: confirm again later
      if (e instanceof PartnerTransientError) throw unavailable('LAB_UNAVAILABLE', 'The lab could not be reached; try again');
      throw e;
    }
  }

  private view(r: { id: string; labId: string; action: string; note: string | null; proposedBy: string; status: string; decidedBy: string | null; decidedAt: Date | null; labAnswer: string | null; createdAt: Date }) {
    return { id: r.id, labId: r.labId, action: r.action, note: r.note, proposedBy: r.proposedBy, status: r.status, decidedBy: r.decidedBy, decidedAt: r.decidedAt?.toISOString() ?? null, labAnswer: r.labAnswer, createdAt: r.createdAt.toISOString() };
  }
}
