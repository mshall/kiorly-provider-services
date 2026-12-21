import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';

/** Read port of the tables this module owns (MasterOrganization, RegistryFacility, RegistryBranch, RegistryPractitioner, RegistryAffiliation, IdentityRegistration): shared code reads them through ZoneReads, never through Prisma (boundary rule R4). Read-only view of the owner's own delegate. */
@Injectable()
export class ProviderRegistryZoneReads implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly reads: ZoneReads) {}
  onModuleInit(): void {
    this.reads.provide('MasterOrganization', this.prisma.masterOrganization);
    this.reads.provide('RegistryFacility', this.prisma.registryFacility);
    this.reads.provide('RegistryBranch', this.prisma.registryBranch);
    this.reads.provide('RegistryPractitioner', this.prisma.registryPractitioner);
    this.reads.provide('RegistryAffiliation', this.prisma.registryAffiliation);
    this.reads.provide('IdentityRegistration', this.prisma.identityRegistration);
  }
}
