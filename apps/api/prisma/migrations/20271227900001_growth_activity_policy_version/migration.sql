-- AH-C2 criterion 7 finding 2 (C7): the derived schema declares model GrowthActivityPolicyVersion
-- (platform 0.16.0) but the committed baseline predates it, so a freshly migrated Provider database
-- has no such table. Additive and idempotent: CREATE ... IF NOT EXISTS only, no drop, no data change.
-- DDL identical to the Marketplace ledger (20271215180000_r10_provider_crm_activity_followup).
CREATE TABLE IF NOT EXISTS "GrowthActivityPolicyVersion" (
  "id" TEXT NOT NULL,
  "market" TEXT NOT NULL DEFAULT 'EG',
  "vertical" TEXT NOT NULL DEFAULT 'ALL',
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "thresholds" JSONB NOT NULL,
  "meaningfulActivityKinds" JSONB NOT NULL,
  "productMilestones" JSONB NOT NULL,
  "marker" TEXT NOT NULL DEFAULT 'PROPOSED_DEFAULT',
  "createdBy" TEXT NOT NULL,
  "approvedBy" TEXT,
  "activatedAt" TIMESTAMP(3),
  "retiredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GrowthActivityPolicyVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "GrowthActivityPolicyVersion_market_vertical_version_key" ON "GrowthActivityPolicyVersion"("market", "vertical", "version");
CREATE INDEX IF NOT EXISTS "GrowthActivityPolicyVersion_market_status_idx" ON "GrowthActivityPolicyVersion"("market", "status");
CREATE INDEX IF NOT EXISTS "GrowthActivityPolicyVersion_status_activatedAt_idx" ON "GrowthActivityPolicyVersion"("status", "activatedAt");
