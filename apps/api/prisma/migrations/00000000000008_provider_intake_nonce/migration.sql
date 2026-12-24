-- Additive (W158, V20.2 Finding B): replay ledger of the provider's public partner intake, owned by the provider database.
-- The older table "PartnerIntakeNonce" (baseline) is left in place and no longer written by the provider (expand now, contract later: dropping it is a separate, later migration).
CREATE TABLE "ProviderIntakeNonce" (
    "id" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderIntakeNonce_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProviderIntakeNonce_seenAt_idx" ON "ProviderIntakeNonce"("seenAt");
