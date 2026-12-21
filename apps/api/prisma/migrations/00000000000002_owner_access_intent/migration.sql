-- CreateTable
CREATE TABLE "OwnerAccessIntent" (
    "id" TEXT NOT NULL,
    "intentKey" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "zone" TEXT NOT NULL,
    "delegate" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "compensations" JSONB NOT NULL DEFAULT '[]',
    "uncompensated" JSONB NOT NULL DEFAULT '[]',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolveAfter" TIMESTAMP(3) NOT NULL,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),
    "compensatedAt" TIMESTAMP(3),

    CONSTRAINT "OwnerAccessIntent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OwnerAccessIntent_intentKey_key" ON "OwnerAccessIntent"("intentKey");

-- CreateIndex
CREATE INDEX "OwnerAccessIntent_status_nextAttemptAt_idx" ON "OwnerAccessIntent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "OwnerAccessIntent_status_resolveAfter_idx" ON "OwnerAccessIntent"("status", "resolveAfter");

-- CreateIndex
CREATE INDEX "OwnerAccessIntent_flowId_idx" ON "OwnerAccessIntent"("flowId");

