-- D-AR Provider Market Availability (AH-C3 slice 2 U3): additive policy store. Rollback: drop the three tables (no existing table touched).
CREATE TABLE "ProviderAvailabilityPolicy" (
    "id" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "setVersion" INTEGER NOT NULL,
    "scope" JSONB NOT NULL,
    "level" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "modes" TEXT[] NOT NULL,
    "operationClasses" TEXT[] NOT NULL,
    "effect" TEXT NOT NULL,
    "params" JSONB,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "reasonCode" TEXT NOT NULL,
    "authorRef" TEXT NOT NULL,
    "approverRef" TEXT,
    "approvalRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderAvailabilityPolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProviderAvailabilityPolicy_policyId_version_key" ON "ProviderAvailabilityPolicy"("policyId", "version");
CREATE INDEX "ProviderAvailabilityPolicy_setVersion_idx" ON "ProviderAvailabilityPolicy"("setVersion");
CREATE INDEX "ProviderAvailabilityPolicy_status_idx" ON "ProviderAvailabilityPolicy"("status");

CREATE TABLE "ProviderAvailabilityPolicySet" (
    "id" TEXT NOT NULL,
    "setVersion" INTEGER NOT NULL DEFAULT 0,
    "emergencyEpoch" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProviderAvailabilityPolicySet_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProviderAvailabilityAudit" (
    "id" TEXT NOT NULL,
    "actorRef" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "beforeId" TEXT,
    "afterId" TEXT,
    "reasonCode" TEXT,
    "correlationId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderAvailabilityAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProviderAvailabilityAudit_at_idx" ON "ProviderAvailabilityAudit"("at");
