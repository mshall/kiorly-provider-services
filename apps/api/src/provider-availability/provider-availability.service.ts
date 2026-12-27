import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { validatePolicyInput, nextPolicyVersion, nextSetVersion, isLoosening, type ProviderAvailabilityPolicyInput } from './availability-policy.core';
import { toProviderAvailabilityPolicy, type AvailabilityPolicyRow } from './availability-snapshot.reader';

/** D-AR Provider Market Availability U3: append-only policy store (service half). */
const SET_ID = 'singleton';

@Injectable()
export class ProviderAvailabilityService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    return this.prisma.providerAvailabilityPolicy.findMany({ orderBy: [{ policyId: 'asc' }, { version: 'desc' }] });
  }

  async snapshot() {
    const set = await this.prisma.providerAvailabilityPolicySet.findUnique({ where: { id: SET_ID } });
    const policies = await this.prisma.providerAvailabilityPolicy.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ policyId: 'asc' }, { version: 'desc' }] });
    return { contractId: 'provider.availability.v1', setVersion: set?.setVersion ?? 0, emergencyEpoch: set?.emergencyEpoch ?? 0, generatedAt: new Date().toISOString(), policies: policies.map((p) => toProviderAvailabilityPolicy(p as unknown as AvailabilityPolicyRow)) };
  }

  /** New version of one logical policy; append-only (the previous version stays). */
  async createVersion(input: ProviderAvailabilityPolicyInput & { policyId: string }, actorRef: string) {
    const errors = validatePolicyInput({ ...input, authorRef: actorRef });
    if (errors.length) throw badRequest('PMA_POLICY_INVALID', errors.join(','));
    const prior = await this.prisma.providerAvailabilityPolicy.findMany({ where: { policyId: input.policyId }, select: { version: true, effect: true } });
    const version = nextPolicyVersion(prior.map((p) => p.version));
    const set = await this.prisma.providerAvailabilityPolicySet.findUnique({ where: { id: SET_ID } });
    const setVersion = nextSetVersion(set?.setVersion ?? 0);
    const data = { ...input, authorRef: actorRef, version, setVersion, modes: input.modes ?? [], operationClasses: input.operationClasses ?? [], effectiveFrom: new Date(input.effectiveFrom!), ...(input.effectiveTo ? { effectiveTo: new Date(input.effectiveTo) } : {}) } as any;
    const created = await this.prisma.providerAvailabilityPolicy.create({ data });
    await this.prisma.providerAvailabilityPolicySet.upsert({ where: { id: SET_ID }, create: { id: SET_ID, setVersion, emergencyEpoch: set?.emergencyEpoch ?? 0 }, update: { setVersion } });
    await this.prisma.providerAvailabilityAudit.create({ data: { actorRef, action: 'POLICY_VERSION_CREATED', afterId: created.id, correlationId: null } });
    return { ...created, requiresSecondApprover: isLoosening(prior[prior.length - 1]?.effect, input.effect) };
  }
}
