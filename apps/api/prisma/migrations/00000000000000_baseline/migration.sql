-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "AccountSanction" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "reportId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "endsAt" TIMESTAMP(3),
    "appealNote" TEXT,
    "appealedAt" TIMESTAMP(3),
    "appealDecision" TEXT,
    "appealReason" TEXT,
    "decidedBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "AccountSanction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsEvent" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "specialtyCode" TEXT,
    "providerId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "code" TEXT,
    "district" TEXT,
    "careType" TEXT,
    "serviceLocation" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalAudit" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "ticketNo" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalRecord" (
    "id" TEXT NOT NULL,
    "ticketNo" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "scopeId" TEXT NOT NULL DEFAULT '',
    "market" TEXT,
    "requestedBy" TEXT NOT NULL,
    "approverSub" TEXT NOT NULL,
    "approverName" TEXT NOT NULL,
    "approvedOn" TIMESTAMP(3) NOT NULL,
    "justificationCategory" TEXT NOT NULL,
    "justificationNote" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "expiresAt" TIMESTAMP(3),
    "externalRef" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditChainCheckpoint" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "upToAt" TIMESTAMP(3) NOT NULL,
    "upToId" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "chainHash" TEXT NOT NULL,
    "prevChainHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditChainCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "resourceId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthSession" (
    "id" TEXT NOT NULL,
    "sid" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "clientId" TEXT,
    "device" TEXT,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingEvent" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingIntent" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "tenantId" TEXT,
    "typeId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'MARKETPLACE',
    "holdId" TEXT,
    "holdExternalRef" TEXT,
    "holdExpiresAt" TIMESTAMP(3),
    "callState" TEXT NOT NULL DEFAULT 'NONE',
    "kiorlyAppointmentId" TEXT,
    "kiorlyPatientId" TEXT,
    "kiorlyVersion" INTEGER NOT NULL DEFAULT 0,
    "confirmationDueAt" TIMESTAMP(3),
    "cancelledBy" TEXT,
    "cancellationReason" TEXT,
    "depositRefundable" BOOLEAN,
    "failureCode" TEXT,
    "depositStatus" TEXT NOT NULL DEFAULT 'NONE',
    "depositAmountMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "feeMinor" INTEGER,
    "patientSnapshot" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "terminalAt" TIMESTAMP(3),
    "serviceLocation" TEXT NOT NULL DEFAULT 'IN_CLINIC',
    "careType" TEXT NOT NULL DEFAULT 'DOCTORS',
    "visitDistrict" TEXT,
    "homeState" TEXT,
    "homeSurchargeMinor" INTEGER NOT NULL DEFAULT 0,
    "assignee" JSONB,
    "enRouteAt" TIMESTAMP(3),
    "etaMinutes" INTEGER,
    "arrivedAt" TIMESTAMP(3),
    "abortedAt" TIMESTAMP(3),
    "carePlanId" TEXT,
    "telehealth" JSONB,
    "acquisitionOrigin" TEXT,
    "attributionDecisionId" TEXT,
    "urgency" TEXT,

    CONSTRAINT "BookingIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingVisitAddress" (
    "bookingId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "governorate" TEXT,
    "district" TEXT NOT NULL,
    "addressEnc" TEXT,
    "maskAfter" TIMESTAMP(3),
    "maskedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingVisitAddress_pkey" PRIMARY KEY ("bookingId")
);

-- CreateTable
CREATE TABLE "CareFamilyGrant" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "memberSub" TEXT NOT NULL,
    "memberPhoneMasked" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CareFamilyGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarePlanBooking" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "typeId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "visitDistrict" TEXT,
    "visitAddressId" TEXT,
    "preferredStartDate" TIMESTAMP(3),
    "notesEnc" TEXT,
    "kiorlyCarePlanId" TEXT,
    "planKind" TEXT,
    "planJson" JSONB,
    "serviceLocation" TEXT,
    "endedReason" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CarePlanBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelDeadLetter" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RETRY_SCHEDULED',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "lastError" TEXT NOT NULL,
    "provider" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "deadReason" TEXT,
    "decidedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelDeadLetter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClinicSiteBooking" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT,
    "bookingId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "arrivalNoticedAt" TIMESTAMP(3),
    "transferOf" TEXT,
    "rebookOf" TEXT,
    "quotedDepositMinor" INTEGER NOT NULL DEFAULT 0,
    "quotedDepositRequired" BOOLEAN NOT NULL DEFAULT false,
    "claimedAt" TIMESTAMP(3),
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClinicSiteBooking_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "ClinicSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "feeMinor" INTEGER NOT NULL,
    "depositMinor" INTEGER NOT NULL,
    "depositRequired" BOOLEAN NOT NULL,
    "currency" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "followUpFree" BOOLEAN NOT NULL DEFAULT false,
    "followUpReason" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClinicSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

-- CreateTable
CREATE TABLE "CmsContentDocument" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "publishedVersion" INTEGER,
    "scheduledPublishAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CmsContentDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsContentVersion" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "previewToken" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "validatedAt" TIMESTAMP(3),
    "previewedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "scheduledPublishAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "rolledBackFromVersion" INTEGER,

    CONSTRAINT "CmsContentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsPublishRun" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "leaseHolder" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CmsPublishRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmsPublishStaging" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "contentKey" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "publishedBy" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,

    CONSTRAINT "CmsPublishStaging_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionAttempt" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT,
    "providerRef" TEXT,
    "payoutRef" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "failureCode" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "scheduledFor" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "executedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionClaim" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "clinicId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sourceKind" TEXT NOT NULL DEFAULT 'CLINIC_CHARGE',
    "chargeId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "decisionRef" TEXT,
    "policyVersion" TEXT,
    "origin" TEXT NOT NULL DEFAULT '',
    "amountMinor" INTEGER NOT NULL,
    "decisionAmountMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "feeBasisMinor" INTEGER,
    "sponsoredDiscountMinor" INTEGER,
    "basisPolicyVersion" TEXT,
    "chargeStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "attendedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "disputeDeadline" TIMESTAMP(3),
    "disputeStatus" TEXT,
    "lastEventAt" TIMESTAMP(3),
    "collectionStatus" TEXT NOT NULL DEFAULT 'UNCOLLECTED',
    "runId" TEXT,
    "collectedMinor" INTEGER NOT NULL DEFAULT 0,
    "reversedAfterCollection" BOOLEAN NOT NULL DEFAULT false,
    "rateSource" TEXT,
    "ratePolicyId" TEXT,
    "rateSnapshot" JSONB,
    "tender" TEXT,
    "tenderMethod" TEXT,
    "tenderDetail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionExportAudit" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "view" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "scopeOrg" TEXT,
    "filter" JSONB,
    "rowCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionExportAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionOrgProvider" (
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "provider" TEXT NOT NULL,
    "chosenBy" TEXT NOT NULL,
    "chosenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionOrgProvider_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "CommissionOrgRateLink" (
    "orgRef" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "defaultPolicyId" TEXT,
    "defaultVersion" INTEGER,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastPushedAt" TIMESTAMP(3),
    "lastPushedVersion" TEXT,

    CONSTRAINT "CommissionOrgRateLink_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "CommissionPolicy" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "settings" JSONB NOT NULL,
    "note" TEXT,
    "provenance" TEXT,
    "seedVersion" INTEGER,
    "proposedBy" TEXT NOT NULL,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "CommissionPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionRatePolicy" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "scopeRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'RATE',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "spec" JSONB,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "requestedFrom" TIMESTAMP(3),
    "reason" TEXT,
    "provenance" TEXT,
    "seedVersion" INTEGER,
    "proposedBy" TEXT NOT NULL,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "CommissionRatePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionRun" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "periodKey" TEXT NOT NULL,
    "cutoffAt" TIMESTAMP(3) NOT NULL,
    "collectAt" TIMESTAMP(3) NOT NULL,
    "modeRequested" TEXT,
    "mode" TEXT NOT NULL,
    "fallbackReason" TEXT,
    "provider" TEXT,
    "status" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "claimsCount" INTEGER NOT NULL DEFAULT 0,
    "claimsMinor" INTEGER NOT NULL DEFAULT 0,
    "collectedMinor" INTEGER NOT NULL DEFAULT 0,
    "deductedMinor" INTEGER NOT NULL DEFAULT 0,
    "invoicedMinor" INTEGER NOT NULL DEFAULT 0,
    "paidMinor" INTEGER NOT NULL DEFAULT 0,
    "settingsJson" JSONB NOT NULL,
    "invoiceNo" TEXT,
    "invoiceDueAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionSavedMethod" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "tokenRef" TEXT NOT NULL,
    "brand" TEXT,
    "last4" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "methodTokenId" TEXT,

    CONSTRAINT "CommissionSavedMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionTimeline" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "detail" JSONB,
    "actor" TEXT NOT NULL DEFAULT 'system',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionTimeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommsNonce" (
    "keyId" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsNonce_pkey" PRIMARY KEY ("keyId","nonce")
);

-- CreateTable
CREATE TABLE "CommsProductConfig" (
    "product" TEXT NOT NULL,
    "callbackUrl" TEXT,
    "callbackSecretEnc" TEXT,
    "allowedIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "orgIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lookupBaseUrl" TEXT,
    "hubKeyId" TEXT,
    "hubKeySecretEnc" TEXT,
    "callbackSecretRef" TEXT,
    "hubKeySecretRef" TEXT,
    "replyRouting" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsProductConfig_pkey" PRIMARY KEY ("product")
);

-- CreateTable
CREATE TABLE "CommsSenderProfile" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "emailFromName" TEXT,
    "replyTo" TEXT,
    "smsSenderId" TEXT,
    "whatsappMode" TEXT NOT NULL DEFAULT 'SHARED',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsSenderProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommsTemplate" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "purposes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "variables" JSONB NOT NULL,
    "required" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "textEn" TEXT NOT NULL,
    "textAr" TEXT NOT NULL,
    "subjectEn" TEXT NOT NULL,
    "subjectAr" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommsTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Communication" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "branchId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "purpose" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "templateVersion" INTEGER,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "recipientRef" TEXT NOT NULL,
    "recipientKind" TEXT NOT NULL,
    "subjectRef" TEXT,
    "contactEnc" TEXT,
    "contactHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "variablesEnc" TEXT,
    "consentBasis" TEXT NOT NULL,
    "consentRef" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "failureCode" TEXT,
    "plannedChannels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notBefore" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "correlationId" TEXT,
    "finalAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renderInfo" JSONB,

    CONSTRAINT "Communication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationAttempt" (
    "id" TEXT NOT NULL,
    "communicationId" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "provider" TEXT,
    "messageLogId" TEXT,
    "status" TEXT NOT NULL,
    "failureCode" TEXT,
    "units" INTEGER,
    "costMinor" INTEGER,
    "currency" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationDedupe" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "recipientRef" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunicationDedupe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationSuppression" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "channel" TEXT NOT NULL,
    "addressHash" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),

    CONSTRAINT "CommunicationSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Complaint" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "bookingId" TEXT,
    "category" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "homeVisit" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Complaint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConductReport" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "bookingRef" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "outcome" TEXT,
    "decidedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "ConductReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "version" TEXT NOT NULL DEFAULT 'TODO_NEEDS_HUMAN_v0',
    "source" TEXT NOT NULL DEFAULT 'app',
    "channel" TEXT,
    "ipHash" TEXT,
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContentTranslation" (
    "id" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityKey" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "reviewStatus" TEXT NOT NULL DEFAULT 'MACHINE_DRAFT',
    "lifecycle" TEXT NOT NULL DEFAULT 'DRAFT',
    "origin" TEXT NOT NULL DEFAULT 'EDITOR',
    "sourceRevision" TEXT NOT NULL,
    "sourceLanguage" TEXT NOT NULL DEFAULT 'en',
    "vendorStatus" TEXT,
    "authorSub" TEXT NOT NULL,
    "reviewerSub" TEXT,
    "approverSub" TEXT,
    "note" TEXT,
    "rolledBackFromVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "ContentTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlCenterJitGrant" (
    "id" TEXT NOT NULL,
    "granteeSub" TEXT NOT NULL,
    "grantedRoles" TEXT[],
    "reason" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "requestedRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requestedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedBy" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "activatedAt" TIMESTAMP(3),
    "ttlMinutes" INTEGER,
    "scopeProduct" TEXT,
    "scopeMarket" TEXT,
    "scopeVertical" TEXT,
    "scopeOrgId" TEXT,
    "staffMemberId" TEXT,
    "ticketRef" TEXT,
    "revokeReason" TEXT,

    CONSTRAINT "ControlCenterJitGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlState" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControlState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateLead" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "source" TEXT NOT NULL,
    "referrerOrgRef" TEXT,
    "referralRef" TEXT,
    "companyName" TEXT NOT NULL,
    "sizeBucket" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "contactRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "ownerSub" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "accountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CorporateLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorporateLeadHistory" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorporateLeadHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSuccessAccount" (
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "ownerSub" TEXT,
    "ownerAssignedBy" TEXT,
    "ownerAssignedAt" TIMESTAMP(3),
    "renewalDueAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSuccessAccount_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "DashboardLayout" (
    "sub" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "layout" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DashboardLayout_pkey" PRIMARY KEY ("sub","dashboardId","context")
);

-- CreateTable
CREATE TABLE "DataRequest" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "result" JSONB,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "DataRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DentalLink" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "patientRef" TEXT NOT NULL,
    "clinicName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "DentalLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DentalSiteMedia" (
    "organizationId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "branchId" TEXT,
    "kind" TEXT NOT NULL,
    "subjectRef" TEXT,
    "contentHash" TEXT NOT NULL,
    "reviewState" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewedHash" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "consentKind" TEXT NOT NULL DEFAULT 'NONE',
    "consentId" TEXT,
    "grantedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "derivatives" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DentalSiteMedia_pkey" PRIMARY KEY ("organizationId","assetId")
);

-- CreateTable
CREATE TABLE "DentalSitePurge" (
    "purgeId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "tags" TEXT[],
    "derivativeIds" TEXT[],
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "DentalSitePurge_pkey" PRIMARY KEY ("purgeId")
);

-- CreateTable
CREATE TABLE "DentalSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "targetBranchId" TEXT NOT NULL,
    "clinicianId" TEXT,
    "chairId" TEXT,
    "equipmentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "durationMinutes" INTEGER,
    "totalMinor" INTEGER NOT NULL,
    "depositMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "acceptMode" TEXT NOT NULL,
    "cancellationCutoffHours" INTEGER NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DentalSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

-- CreateTable
CREATE TABLE "DentalSiteRequest" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "targetBranchId" TEXT NOT NULL,
    "appointmentRef" TEXT,
    "triageRef" TEXT,
    "clinicianId" TEXT,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "ownerKey" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "acceptMode" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "depositMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "depositRetainedMinor" INTEGER NOT NULL DEFAULT 0,
    "cancellationCutoffHours" INTEGER NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DentalSiteRequest_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "Dependant" (
    "id" TEXT NOT NULL,
    "guardianSub" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "dateOfBirth" TIMESTAMP(3) NOT NULL,
    "gender" TEXT,
    "relationship" TEXT NOT NULL,
    "evidence" TEXT,
    "expiresAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Dependant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceToken" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "appVersion" TEXT,
    "locale" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "DeviceToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseOnboarding" (
    "id" TEXT NOT NULL,
    "parentOrgRef" TEXT NOT NULL,
    "parentApplicationId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "label" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "rosterSha256" TEXT,
    "reportHash" TEXT,
    "createdBy" TEXT NOT NULL,
    "requestedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseOnboarding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseUnit" (
    "id" TEXT NOT NULL,
    "enterpriseId" TEXT NOT NULL,
    "unitRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "verticals" TEXT[],
    "overrides" JSONB NOT NULL DEFAULT '{}',
    "inherited" JSONB NOT NULL DEFAULT '[]',
    "applicationId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "errorCode" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyAuthority" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dependantId" TEXT,
    "grantId" TEXT,
    "ownerSub" TEXT NOT NULL,
    "holderSub" TEXT,
    "holderPhoneMasked" TEXT,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "evidenceRef" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyAuthority_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyShare" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "phoneEnc" TEXT NOT NULL,
    "phoneMasked" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "consentAttestedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "stoppedAt" TIMESTAMP(3),
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "lastNotifiedState" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FamilyShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagAudit" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "oldValue" TEXT,
    "newValue" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "ticket" TEXT,
    "expiresAt" TIMESTAMP(3),
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "event" TEXT NOT NULL DEFAULT 'TOGGLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagChangeRequest" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "value" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "ticket" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "requestedBy" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedBy" TEXT,
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "reviewDueAt" TIMESTAMP(3),
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "FlagChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagDefinition" (
    "key" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "class" TEXT NOT NULL,
    "scopes" TEXT[],
    "dependsOn" TEXT[],
    "launchLocked" BOOLEAN NOT NULL DEFAULT false,
    "moneyPath" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "whenOff" TEXT,
    "gateHint" TEXT,
    "gateIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "edition" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagDefinition_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "FlagGateEvidence" (
    "flagKey" TEXT NOT NULL,
    "gateId" TEXT NOT NULL,
    "approver" TEXT NOT NULL,
    "approvedOn" TIMESTAMP(3) NOT NULL,
    "documentUrl" TEXT NOT NULL,
    "approvalTicketId" TEXT,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagGateEvidence_pkey" PRIMARY KEY ("flagKey","gateId")
);

-- CreateTable
CREATE TABLE "FlagValue" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "value" TEXT NOT NULL,
    "reason" TEXT,
    "ticket" TEXT,
    "setBy" TEXT,
    "expiresAt" TIMESTAMP(3),
    "startsAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlagValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpReminder" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "recordId" TEXT,
    "clinicId" TEXT,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'PATIENT',
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUpReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthAttributionDecision" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "bookingId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "policyVersionId" TEXT NOT NULL,
    "inputsHash" TEXT NOT NULL,
    "evidenceTouchIds" TEXT[],
    "firstTouchId" TEXT,
    "lastTouchId" TEXT,
    "lastNonDirectTouchId" TEXT,
    "winningTouchId" TEXT,
    "bookingSnapshot" JSONB,
    "supersedesId" TEXT,
    "actor" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthAttributionDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaign" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "key" TEXT NOT NULL,
    "utmCampaign" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "autoExpiresAt" TIMESTAMP(3),
    "budgetTotalMinor" INTEGER NOT NULL,
    "budgetDailyMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "channels" TEXT[],
    "eligibility" JSONB NOT NULL DEFAULT '{}',
    "utmConfig" JSONB NOT NULL DEFAULT '{}',
    "landingPageId" TEXT,
    "policyVersionId" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "approvedPayloadHash" TEXT,
    "pausedUntil" TIMESTAMP(3),
    "pauseReason" TEXT,
    "thresholdsFiredBp" INTEGER[],
    "statusReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "GrowthCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaignApproval" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decision" TEXT,
    "reason" TEXT,
    "snapshot" JSONB NOT NULL,
    "snapshotHash" TEXT NOT NULL,

    CONSTRAINT "GrowthCampaignApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaignBudgetDaily" (
    "campaignId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "plannedMinor" INTEGER NOT NULL DEFAULT 0,
    "approvedSpendMinor" INTEGER NOT NULL DEFAULT 0,
    "pendingSpendMinor" INTEGER NOT NULL DEFAULT 0,
    "utilisationBp" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthCampaignBudgetDaily_pkey" PRIMARY KEY ("campaignId","day")
);

-- CreateTable
CREATE TABLE "GrowthCampaignCreative" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "assetRef" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "checksum" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthCampaignCreative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthCampaignStatusHistory" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthCampaignStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthConfigVersion" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "scopeId" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "payload" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "ticket" TEXT,
    "reason" TEXT,
    "checksum" TEXT NOT NULL,
    "supersedesId" TEXT,
    "announcement" TEXT,

    CONSTRAINT "GrowthConfigVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthJobRun" (
    "id" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "rows" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "GrowthJobRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProviderProspect" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "vertical" TEXT NOT NULL DEFAULT 'CLINIC',
    "displayName" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'PROSPECT',
    "source" TEXT NOT NULL DEFAULT 'OUTBOUND',
    "sourceDetail" TEXT,
    "contactPrefChannel" TEXT,
    "contactOutcome" TEXT,
    "ownerSub" TEXT,
    "demoAt" TIMESTAMP(3),
    "proposalRef" TEXT,
    "offerRef" TEXT,
    "migrationAssessmentStatus" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "linkedOrgRef" TEXT,
    "registrationState" TEXT NOT NULL DEFAULT 'UNREGISTERED',
    "lostReason" TEXT,
    "duplicateOfId" TEXT,
    "duplicateInvestigationStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "followUpAt" TIMESTAMP(3),
    "notes" TEXT NOT NULL DEFAULT '',
    "importBatchRef" TEXT,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "convertedAt" TIMESTAMP(3),
    "lostAt" TIMESTAMP(3),
    "reEngagedAt" TIMESTAMP(3),
    "onboardingHandoffAt" TIMESTAMP(3),

    CONSTRAINT "GrowthProviderProspect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthProviderProspectHistory" (
    "id" TEXT NOT NULL,
    "prospectId" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthProviderProspectHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthRevenueFact" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "kind" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "bookingId" TEXT,
    "status" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "origin" TEXT NOT NULL DEFAULT '',
    "basis" TEXT NOT NULL DEFAULT 'CLINIC_FACT',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthRevenueFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthSlug" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrowthSlug_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrowthVisitorConsent" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "analytics" BOOLEAN NOT NULL,
    "marketing" BOOLEAN NOT NULL DEFAULT false,
    "textVersion" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'web',
    "evidence" TEXT,
    "ipHash" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrowthVisitorConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityAccountClaim" (
    "facilityId" TEXT,
    "confirmedBy" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "intendedSub" TEXT,
    "intendedPhoneHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedBy" TEXT,
    "evidenceRef" TEXT,
    "issuedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityAccountClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityAccountDispute" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "raisedBy" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "decidedBy" TEXT,
    "reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "IdentityAccountDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityChangeEvent" (
    "id" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityChangeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityCredential" (
    "id" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "scope" TEXT[],
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "evidenceRef" TEXT NOT NULL,
    "verificationMethod" TEXT,
    "verificationSource" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "submittedBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityDispute" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidenceRefs" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openedBy" TEXT NOT NULL,
    "resolvedBy" TEXT,
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "IdentityDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityDuplicateCandidate" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "aId" TEXT NOT NULL,
    "bId" TEXT NOT NULL,
    "strength" TEXT NOT NULL,
    "reasons" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityDuplicateCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMapping" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "canonicalId" TEXT NOT NULL,
    "originalCanonicalId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "sourceOrgRef" TEXT NOT NULL DEFAULT '',
    "localId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "migrationRunId" TEXT,
    "createdBy" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMergeRecord" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "proposalId" TEXT NOT NULL,
    "undoneBy" TEXT,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityMergeRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMigrationItem" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "sourceOrgRef" TEXT NOT NULL DEFAULT '',
    "localId" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "decision" TEXT NOT NULL,
    "candidateIds" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "IdentityMigrationItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityMigrationRun" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRY_RUN',
    "summary" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityMigrationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityNotice" (
    "id" TEXT NOT NULL,
    "recipientKind" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityOrgUnit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "parentId" TEXT,
    "branchId" TEXT,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityOrgUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityProposal" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "evidenceRefs" TEXT[],
    "reason" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "proposedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityRegistration" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "authority" TEXT NOT NULL,
    "scheme" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "valueNorm" TEXT NOT NULL,
    "validTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityRelationship" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "targetKind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "branchId" TEXT,
    "allBranches" BOOLEAN NOT NULL DEFAULT false,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "permissions" TEXT[],
    "restrictions" JSONB NOT NULL DEFAULT '{}',
    "agreementRef" TEXT,
    "evidenceRef" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validTo" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "requestedBy" TEXT NOT NULL,
    "requestedSide" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "suspendedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityRelationship_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityReviewItem" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagingBooking" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "referralId" TEXT NOT NULL,
    "referralVersion" INTEGER NOT NULL,
    "slotStartsAt" TIMESTAMP(3) NOT NULL,
    "slotEndsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CONFIRMED',
    "cancelReason" TEXT,
    "partnerRef" TEXT,
    "switches" JSONB NOT NULL,
    "reportId" TEXT,
    "reportHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImagingBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagingFacilityDecisionRequest" (
    "id" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "proposedBy" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImagingFacilityDecisionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagingFacilityLink" (
    "id" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "radiologyOrgId" TEXT NOT NULL,
    "linkedBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImagingFacilityLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagingFacilityRecord" (
    "id" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "governorate" TEXT,
    "area" TEXT,
    "modalities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "verification" TEXT NOT NULL DEFAULT 'NOT_VERIFIED',
    "licenceNo" TEXT,
    "licenceValidUntil" TIMESTAMP(3),
    "radiationLicenceNo" TEXT,
    "radiationLicenceValidUntil" TIMESTAMP(3),
    "licenceSource" TEXT,
    "licenceIssuer" TEXT,
    "licenceEvidenceRef" TEXT,
    "licenceEvidenceBy" TEXT,
    "licenceEvidenceAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'RADIOLOGY_SYNC',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImagingFacilityRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagingReferral" (
    "id" TEXT NOT NULL,
    "referralId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sub" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "priority" TEXT NOT NULL DEFAULT 'ROUTINE',
    "digestSha256" TEXT NOT NULL,
    "trustLevel" TEXT NOT NULL DEFAULT 'PLATFORM_ATTESTED',
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "supersededBy" TEXT,
    "cancelReason" TEXT,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "bookingId" TEXT,
    "issuedEnvelopeEnc" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImagingReferral_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "orgName" TEXT NOT NULL,
    "label" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "requestedBy" TEXT,
    "requestedAt" TIMESTAMP(3),
    "reportHash" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "summary" JSONB,
    "progress" JSONB,
    "committedAt" TIMESTAMP(3),
    "rolledBackAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportCommitItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COMMITTED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportCommitItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportDecision" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "taskKey" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "params" JSONB,
    "reason" TEXT,
    "decidedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportFile" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "rejectReason" TEXT,
    "sha256" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sniffed" TEXT,
    "storageKey" TEXT,
    "tables" JSONB,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportTask" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "entity" TEXT,
    "status" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "resolvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundEventInbox" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "payloadEnc" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboundEventInbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxEvent" (
    "id" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sourceDb" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "InboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InternalStaffMember" (
    "id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "workEmail" TEXT NOT NULL,
    "passportSub" TEXT,
    "roles" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "onboardedBy" TEXT NOT NULL,
    "onboardedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "offboardedBy" TEXT,
    "offboardedAt" TIMESTAMP(3),
    "offboardReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InternalStaffMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KiorlyPatientLink" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "clinicId" TEXT NOT NULL,
    "kiorlyPatientId" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'LINKED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "statusChangedAt" TIMESTAMP(3),

    CONSTRAINT "KiorlyPatientLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KiorlyPlanPriceProposal" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "planRef" TEXT NOT NULL,
    "planKey" TEXT NOT NULL,
    "marketCode" TEXT NOT NULL,
    "marketRef" TEXT,
    "interval" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'PER_TENANT',
    "currency" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "includedClinicians" INTEGER,
    "extraClinicianAmount" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "requestedFrom" TIMESTAMP(3),
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "warnings" JSONB NOT NULL,
    "preview" JSONB NOT NULL,
    "proposedBy" TEXT NOT NULL,
    "proposedByEmail" TEXT,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "publishedVersion" INTEGER,
    "publishedValidFrom" TIMESTAMP(3),
    "lastError" TEXT,
    "lastAttemptAt" TIMESTAMP(3),

    CONSTRAINT "KiorlyPlanPriceProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KvState" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KvState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "LabBooking" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "registrationId" TEXT,
    "tests" JSONB NOT NULL,
    "collectionType" TEXT NOT NULL,
    "slotStartsAt" TIMESTAMP(3) NOT NULL,
    "slotEndsAt" TIMESTAMP(3) NOT NULL,
    "address" JSONB,
    "status" TEXT NOT NULL,
    "subtotalMinor" INTEGER NOT NULL,
    "collectionFeeMinor" INTEGER NOT NULL DEFAULT 0,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "paymentId" TEXT,
    "partnerOrderId" TEXT,
    "takeRateBps" INTEGER NOT NULL DEFAULT 0,
    "rateSnapshot" JSONB,
    "platformFeeMinor" INTEGER NOT NULL DEFAULT 0,
    "rejectionReason" TEXT,
    "resultRecordId" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'MARKETPLACE',
    "labOrderId" TEXT,
    "performingLabId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabFacilityDecisionRequest" (
    "id" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "proposedBy" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "labAnswer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabFacilityDecisionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabFacilityRecord" (
    "id" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "registrationId" TEXT,
    "name" TEXT,
    "branches" JSONB,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "hours" JSONB,
    "homeCollection" BOOLEAN NOT NULL DEFAULT false,
    "verification" TEXT NOT NULL DEFAULT 'NOT_VERIFIED',
    "licenceNo" TEXT,
    "accreditationBody" TEXT,
    "accreditationScope" JSONB,
    "accreditationValidUntil" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'LAB_VERIFICATION_FEED',
    "sourceEventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabFacilityRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabOrder" (
    "id" TEXT NOT NULL,
    "labOrderId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "issuerKind" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "bookingId" TEXT,
    "providerId" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'ROUTINE',
    "collectionType" TEXT NOT NULL DEFAULT 'EITHER',
    "tests" JSONB NOT NULL,
    "clinicalInfoEnc" TEXT,
    "prescriber" JSONB,
    "digestSha256" TEXT NOT NULL,
    "trustLevel" TEXT NOT NULL DEFAULT 'PLATFORM_ATTESTED',
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "supersededBy" TEXT,
    "cancelReason" TEXT,
    "validUntil" TIMESTAMP(3),
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "labBookingId" TEXT,
    "externalSource" TEXT,
    "issuedEnvelopeEnc" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabSiteHomeArea" (
    "id" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "governorate" TEXT NOT NULL,
    "area" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabSiteHomeArea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabSiteOrder" (
    "orderId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "serviceRequestId" TEXT,
    "rebookOf" TEXT,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "labStatus" TEXT,
    "specimen" JSONB NOT NULL,
    "hadRelease" BOOLEAN NOT NULL DEFAULT false,
    "seenEvents" JSONB NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "claimedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabSiteOrder_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "LabSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "codes" JSONB NOT NULL,
    "collectionType" TEXT NOT NULL,
    "slotStartsAt" TIMESTAMP(3) NOT NULL,
    "slotEndsAt" TIMESTAMP(3) NOT NULL,
    "addressHash" TEXT,
    "serviceRequestId" TEXT,
    "reviewedBy" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "subtotalMinor" INTEGER NOT NULL,
    "collectionFeeMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

-- CreateTable
CREATE TABLE "LabSiteRequest" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "labId" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "source" JSONB NOT NULL,
    "original" JSONB NOT NULL,
    "labOrderId" TEXT,
    "referrerClinicId" TEXT,
    "lines" JSONB NOT NULL,
    "withheldCount" INTEGER NOT NULL DEFAULT 0,
    "state" TEXT NOT NULL,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LabSiteRequest_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "mode" TEXT NOT NULL,
    "intent" TEXT NOT NULL DEFAULT 'JOIN',
    "providerType" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "tradeName" TEXT,
    "contactNameEnc" TEXT NOT NULL,
    "contactRole" TEXT,
    "phoneEnc" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "emailEnc" TEXT,
    "emailHash" TEXT,
    "country" TEXT NOT NULL DEFAULT 'EG',
    "governorate" TEXT,
    "city" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "branches" INTEGER,
    "staffCount" INTEGER,
    "specialties" TEXT[],
    "services" TEXT,
    "currentSoftware" TEXT,
    "licencesEnc" TEXT,
    "modules" TEXT[],
    "goLive" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "contactChannel" TEXT,
    "contactTime" TEXT,
    "noteEnc" TEXT,
    "extra" JSONB NOT NULL DEFAULT '{}',
    "commercial" JSONB,
    "consentTextVersion" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "sourceEnv" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "ipHash" TEXT,
    "ownerSub" TEXT,
    "ownerName" TEXT,
    "lostReason" TEXT,
    "tags" TEXT[],
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "duplicateOfId" TEXT,
    "lastTouchedAt" TIMESTAMP(3),
    "assignedVia" TEXT,
    "routingFlag" TEXT,
    "remindedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadEnrolmentReveal" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "enrolmentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "codeEnc" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "linkChannel" TEXT,
    "linkSentAt" TIMESTAMP(3),
    "otpHash" TEXT,
    "otpExpiresAt" TIMESTAMP(3),
    "otpSentAt" TIMESTAMP(3),
    "otpSends" INTEGER NOT NULL DEFAULT 0,
    "otpFails" INTEGER NOT NULL DEFAULT 0,
    "failsTotal" INTEGER NOT NULL DEFAULT 0,
    "revealedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadEnrolmentReveal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadEvent" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "actorName" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadOnboardingRequest" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "kind" TEXT,
    "legalName" TEXT NOT NULL,
    "providerType" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "modules" TEXT[],
    "market" TEXT NOT NULL,
    "contactRef" TEXT NOT NULL,
    "assigneeSub" TEXT,
    "assigneeName" TEXT,
    "note" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "submittedBy" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "enrolmentId" TEXT,
    "enrolmentIssuedAt" TIMESTAMP(3),
    "enrolmentIssuedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadOnboardingRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "txId" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "debitMinor" INTEGER NOT NULL DEFAULT 0,
    "creditMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerTx" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bookingId" TEXT,
    "paymentId" TEXT,
    "clinicId" TEXT,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerTx_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketOnboardingPlan" (
    "id" TEXT NOT NULL,
    "cc" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "steps" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "readyAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "MarketOnboardingPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceCommissionAccrual" (
    "id" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "bookingSource" TEXT NOT NULL,
    "facilityRef" TEXT,
    "packageRef" TEXT,
    "bookingRef" TEXT,
    "patientFacilityKnown" BOOLEAN NOT NULL DEFAULT false,
    "basisMinor" INTEGER NOT NULL,
    "commissionMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "ruleId" TEXT,
    "ruleVersion" INTEGER,
    "ruleKey" TEXT,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceCommissionAccrual_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceCommissionRule" (
    "id" TEXT NOT NULL,
    "ruleKey" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "bookingSource" TEXT NOT NULL,
    "visitKind" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'MARKET',
    "scopeRef" TEXT,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "percentBps" INTEGER NOT NULL,
    "capMinor" INTEGER,
    "requiresPackageCap" BOOLEAN NOT NULL DEFAULT false,
    "eligibilityNote" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "requestedFrom" TIMESTAMP(3),
    "provenance" TEXT,
    "seedVersion" INTEGER,
    "proposedBy" TEXT NOT NULL,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "MarketplaceCommissionRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceRestriction" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "applicationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),
    "liftedBy" TEXT,

    CONSTRAINT "MarketplaceRestriction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MasterOrganization" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "classifications" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "legalName" TEXT NOT NULL,
    "legalNameAr" TEXT NOT NULL,
    "tradingNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "addresses" JSONB NOT NULL DEFAULT '[]',
    "contacts" JSONB NOT NULL DEFAULT '[]',
    "effectiveFrom" TIMESTAMP(3),
    "registrationAuthority" TEXT NOT NULL,
    "registrationNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "mergedIntoId" TEXT,
    "createdBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MasterOrganization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MasterOrganizationName" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "legalNameAr" TEXT NOT NULL,
    "replacedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "proposalId" TEXT NOT NULL,

    CONSTRAINT "MasterOrganizationName_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "bookingId" TEXT,
    "channel" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "params" JSONB,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "reason" TEXT,
    "scheduledFor" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renderInfo" JSONB,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageLog" (
    "id" TEXT NOT NULL,
    "messageId" TEXT,
    "channel" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'OUT',
    "mode" TEXT NOT NULL DEFAULT 'mock',
    "sub" TEXT,
    "recipient" TEXT,
    "recipientMasked" TEXT NOT NULL,
    "templateId" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "body" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "providerRef" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "requestedLocale" TEXT,
    "templateVersion" INTEGER,
    "translationVersion" INTEGER,
    "translationReview" TEXT,

    CONSTRAINT "MessageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessagingChannelState" (
    "channel" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessagingChannelState_pkey" PRIMARY KEY ("channel","key")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "sub" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "quietStart" INTEGER,
    "quietEnd" INTEGER,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("sub","channel")
);

-- CreateTable
CREATE TABLE "NurseLabRelay" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientRef" TEXT NOT NULL,
    "partnerOrderId" TEXT,
    "registrationId" TEXT,
    "labOrderNumber" TEXT,
    "status" TEXT NOT NULL,
    "lastLabStatus" TEXT,
    "refusalCode" TEXT,
    "reportId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NurseLabRelay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NursingSiteEvent" (
    "siteId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "visitId" TEXT,
    "kind" TEXT NOT NULL,
    "actorRef" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteEvent_pkey" PRIMARY KEY ("siteId","eventKey")
);

-- CreateTable
CREATE TABLE "NursingSiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "serviceKind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "visits" INTEGER NOT NULL,
    "perWeek" INTEGER NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "perVisitServiceMinor" INTEGER NOT NULL,
    "serviceTotalMinor" INTEGER NOT NULL,
    "travelTotalMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NursingSiteQuote_pkey" PRIMARY KEY ("quoteId")
);

-- CreateTable
CREATE TABLE "NursingSiteRequest" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "serviceKind" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "careNeed" TEXT NOT NULL,
    "requesterSub" TEXT NOT NULL,
    "requesterKind" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "subjectKey" TEXT,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "preferredFrom" TIMESTAMP(3) NOT NULL,
    "preferredTo" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "visitsTotal" INTEGER NOT NULL,
    "perWeek" INTEGER NOT NULL,
    "addressState" TEXT NOT NULL DEFAULT 'NOT_PROVIDED',
    "addressRef" TEXT,
    "eligibility" TEXT NOT NULL DEFAULT 'PENDING',
    "eligibilityReason" TEXT,
    "scheduleConfirmedAt" TIMESTAMP(3),
    "journey" JSONB NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "quotedPerVisitMinor" INTEGER NOT NULL,
    "quotedServiceMinor" INTEGER NOT NULL,
    "quotedTravelMinor" INTEGER NOT NULL,
    "quotedTotalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "paymentRef" TEXT,
    "paidMinor" INTEGER NOT NULL DEFAULT 0,
    "refundedMinor" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteRequest_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "NursingSiteStaff" (
    "providerId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "siteScope" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "publicFirstName" TEXT,
    "credentialKind" TEXT NOT NULL,
    "credentialVerified" BOOLEAN NOT NULL DEFAULT false,
    "credentialValidUntil" TIMESTAMP(3) NOT NULL,
    "districts" TEXT[],
    "weekly" JSONB NOT NULL,
    "tzOffsetMinutes" INTEGER NOT NULL DEFAULT 120,
    "travelBufferMinutes" INTEGER NOT NULL DEFAULT 30,
    "leaves" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteStaff_pkey" PRIMARY KEY ("providerId","staffId")
);

-- CreateTable
CREATE TABLE "NursingSiteVisit" (
    "visitId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "providerId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "staffId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "blockFrom" TIMESTAMP(3) NOT NULL,
    "blockTo" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "holding" BOOLEAN NOT NULL DEFAULT true,
    "replacedFrom" TEXT,
    "assignKey" TEXT NOT NULL,
    "completionKey" TEXT,
    "completedAt" TIMESTAMP(3),
    "actualStartedAt" TIMESTAMP(3),
    "shiftMinutes" INTEGER,
    "endKind" TEXT,
    "consumed" BOOLEAN NOT NULL DEFAULT false,
    "handover" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NursingSiteVisit_pkey" PRIMARY KEY ("visitId")
);

-- CreateTable
CREATE TABLE "OnboardingConsultantProposal" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "turnId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "OnboardingConsultantProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnboardingConsultantTurn" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputChars" INTEGER NOT NULL DEFAULT 0,
    "outputChars" INTEGER NOT NULL DEFAULT 0,
    "toolCalls" JSONB NOT NULL DEFAULT '[]',
    "refused" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OnboardingConsultantTurn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OpsStaffContact" (
    "sub" TEXT NOT NULL,
    "name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "roles" TEXT[],
    "locale" TEXT NOT NULL DEFAULT 'en',
    "leadAlerts" BOOLEAN NOT NULL DEFAULT true,
    "channels" TEXT[] DEFAULT ARRAY['EMAIL', 'WHATSAPP', 'PUSH']::TEXT[],
    "leadsSeenAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "roleAssignments" JSONB,

    CONSTRAINT "OpsStaffContact_pkey" PRIMARY KEY ("sub")
);

-- CreateTable
CREATE TABLE "OrganisationAttribute" (
    "orgRef" TEXT NOT NULL,
    "releaseCohort" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrganisationAttribute_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "target" TEXT NOT NULL DEFAULT 'INTERNAL',
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerConnection" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "contactEmail" TEXT,
    "baseUrl" TEXT,
    "clientKey" TEXT,
    "secretsEnc" TEXT,
    "pendingSecretsEnc" TEXT,
    "intakeKeyHash" TEXT,
    "statusTokenHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "readiness" JSONB NOT NULL DEFAULT '{}',
    "verification" JSONB NOT NULL DEFAULT '{}',
    "checks" JSONB NOT NULL DEFAULT '{}',
    "human" JSONB NOT NULL DEFAULT '{}',
    "registrationId" TEXT,
    "decisionReason" TEXT,
    "requestedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "liveAt" TIMESTAMP(3),
    "checksRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerEnrolment" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orgRef" TEXT,
    "label" TEXT NOT NULL,
    "signingKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "revokedBy" TEXT,
    "revokedAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "connectionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerEnrolment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerFunnelMark" (
    "kind" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerFunnelMark_pkey" PRIMARY KEY ("kind","orgRef","stage")
);

-- CreateTable
CREATE TABLE "PartnerIntakeNonce" (
    "id" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerIntakeNonce_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerLead" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "orgName" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "contactRole" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "preferredTime" TEXT,
    "note" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "consentAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "assignee" TEXT,
    "notes" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerRegistration" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "clientSecretEnc" TEXT NOT NULL,
    "webhookSecretEnc" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "labRegistrationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnershipCode" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "maxRedemptions" INTEGER NOT NULL,
    "redeemedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnershipCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnershipCodeRedemption" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "codeId" TEXT NOT NULL,
    "subHash" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnershipCodeRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnershipProgram" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "key" TEXT NOT NULL,
    "partnerRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "rules" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "fundingMode" TEXT NOT NULL DEFAULT 'PLATFORM_MARKETING',
    "budgetMinor" INTEGER NOT NULL DEFAULT 0,
    "perRedemptionMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "campaignId" TEXT,
    "legalTextRef" TEXT,
    "createdBy" TEXT NOT NULL,
    "activatedBy" TEXT,
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnershipProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportApproval" (
    "id" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "providerOrgId" TEXT NOT NULL,
    "providerProduct" TEXT NOT NULL,
    "providerName" TEXT,
    "purpose" TEXT NOT NULL,
    "requestedFields" TEXT[],
    "jti" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "grantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),

    CONSTRAINT "PassportApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportShareEvent" (
    "id" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "kind" TEXT NOT NULL,
    "grantId" TEXT,
    "approvalId" TEXT,
    "jti" TEXT,
    "providerOrgId" TEXT,
    "providerProduct" TEXT,
    "providerName" TEXT,
    "purpose" TEXT,
    "fields" TEXT[],
    "reasonCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassportShareEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportShareGrant" (
    "id" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "providerOrgId" TEXT NOT NULL,
    "providerProduct" TEXT NOT NULL,
    "providerName" TEXT,
    "fields" TEXT[],
    "purpose" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PassportShareGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassportTokenIssue" (
    "id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "subjectSub" TEXT NOT NULL,
    "dependantId" TEXT,
    "purpose" TEXT NOT NULL,
    "providerScope" TEXT NOT NULL,
    "sessionSid" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "redeemedByOrgId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ISSUED',

    CONSTRAINT "PassportTokenIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientAddress" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "governorate" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "addressEnc" TEXT NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "confirmedPhoneLast4" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientInsuranceMembership" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "insurerName" TEXT NOT NULL,
    "administratorName" TEXT,
    "planName" TEXT,
    "networkName" TEXT,
    "memberNumberLast4" TEXT,
    "memberNumberHash" TEXT,
    "policyRef" TEXT,
    "relationship" TEXT NOT NULL DEFAULT 'SELF',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "verificationStatus" TEXT NOT NULL DEFAULT 'PATIENT_DECLARED',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientInsuranceMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientProfile" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "nameEn" TEXT,
    "nameAr" TEXT,
    "dateOfBirth" TIMESTAMP(3),
    "gender" TEXT,
    "nationalIdEnc" TEXT,
    "nationalIdHash" TEXT,
    "preferredLocale" TEXT NOT NULL DEFAULT 'ar',
    "market" TEXT NOT NULL DEFAULT 'EG',
    "noShowCount" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientReliabilityPrefs" (
    "sub" TEXT NOT NULL,
    "badgeConsent" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientReliabilityPrefs_pkey" PRIMARY KEY ("sub")
);

-- CreateTable
CREATE TABLE "PayFraudAssessment" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "organisationId" TEXT,
    "score" INTEGER NOT NULL,
    "band" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "signals" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayFraudAssessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayKillSwitch" (
    "id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "activatedBy" TEXT NOT NULL,
    "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftRequestedBy" TEXT,
    "liftRequestedAt" TIMESTAMP(3),
    "liftedBy" TEXT,
    "liftedAt" TIMESTAMP(3),

    CONSTRAINT "PayKillSwitch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayLink" (
    "token" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "externalRef" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paymentIntentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayLink_pkey" PRIMARY KEY ("token")
);

-- CreateTable
CREATE TABLE "PayLinkIssue" (
    "id" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "branchId" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "rail" TEXT NOT NULL DEFAULT 'card',
    "qrKind" TEXT NOT NULL DEFAULT 'LINK',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "paymentIntentId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product" TEXT,
    "merchantId" TEXT,
    "method" TEXT,
    "subjectType" TEXT,
    "idempotencyKey" TEXT,
    "tokenEnc" TEXT,

    CONSTRAINT "PayLinkIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayMatchSignal" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "pspRef" TEXT NOT NULL,
    "reference" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "payerMasked" TEXT,
    "eventKind" TEXT NOT NULL DEFAULT 'payment.captured',
    "fileId" TEXT,
    "decision" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "targetKind" TEXT,
    "targetId" TEXT,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reasons" JSONB NOT NULL,
    "candidates" JSONB NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayMatchSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayOrgProviderPref" (
    "organisationId" TEXT NOT NULL,
    "order" JSONB NOT NULL,
    "blocked" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayOrgProviderPref_pkey" PRIMARY KEY ("organisationId")
);

-- CreateTable
CREATE TABLE "PayRoutingDecision" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT,
    "mode" TEXT NOT NULL,
    "configVersion" INTEGER NOT NULL,
    "policyLabel" TEXT NOT NULL,
    "ruleId" TEXT,
    "strategy" TEXT NOT NULL,
    "canary" BOOLEAN NOT NULL DEFAULT false,
    "override" BOOLEAN NOT NULL DEFAULT false,
    "chosen" TEXT,
    "ordered" JSONB NOT NULL,
    "candidates" JSONB NOT NULL,
    "shadow" JSONB,
    "context" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayRoutingDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayWebhookInbox" (
    "id" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "paymentRef" TEXT,
    "state" TEXT NOT NULL,
    "result" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failureClass" TEXT,
    "lastError" TEXT,
    "eventEnc" TEXT NOT NULL,
    "rawEnc" TEXT,
    "replays" INTEGER NOT NULL DEFAULT 0,
    "lastReplayBy" TEXT,
    "lastReplayAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayWebhookInbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAttempt" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "operation" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "adapterVersion" TEXT NOT NULL,
    "merchantId" TEXT,
    "configVersion" INTEGER NOT NULL,
    "routingDecisionId" TEXT,
    "environment" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'STARTED',
    "failureClass" TEXT,
    "failureCode" TEXT,
    "providerRef" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentDispute" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "pspDisputeRef" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "reasonCode" TEXT,
    "evidenceDueAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "holds" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT,
    "evidenceSubmittedAt" TIMESTAMP(3),
    "liability" TEXT,
    "providerAccountId" TEXT,

    CONSTRAINT "PaymentDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentIntent" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT,
    "payLinkToken" TEXT,
    "sub" TEXT,
    "clinicId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "psp" TEXT NOT NULL,
    "pspRef" TEXT,
    "checkoutUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CREATED',
    "refundedMinor" INTEGER NOT NULL DEFAULT 0,
    "feeMinor" INTEGER NOT NULL DEFAULT 0,
    "releasedAt" TIMESTAMP(3),
    "releaseKind" TEXT,
    "payoutId" TEXT,
    "purpose" TEXT NOT NULL DEFAULT 'DEPOSIT',
    "orderRef" TEXT,
    "capturedAt" TIMESTAMP(3),
    "kiorlyNotified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "reviewState" TEXT,
    "reviewReason" TEXT,
    "heldForReviewAt" TIMESTAMP(3),
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rewardMinor" INTEGER NOT NULL DEFAULT 0,
    "rewardPostedMinor" INTEGER NOT NULL DEFAULT 0,
    "sponsoredMinor" INTEGER NOT NULL DEFAULT 0,
    "sponsoredPostedMinor" INTEGER NOT NULL DEFAULT 0,
    "sponsoredVoidedMinor" INTEGER NOT NULL DEFAULT 0,
    "corporateMinor" INTEGER NOT NULL DEFAULT 0,
    "corporatePostedMinor" INTEGER NOT NULL DEFAULT 0,
    "corporateVoidedMinor" INTEGER NOT NULL DEFAULT 0,
    "authorizedAt" TIMESTAMP(3),
    "voidedAt" TIMESTAMP(3),
    "cardFingerprint" TEXT,
    "cardBrand" TEXT,
    "cardLast4" TEXT,
    "threeDsStatus" TEXT,
    "disputeState" TEXT,
    "pspMode" TEXT,
    "lastPolledAt" TIMESTAMP(3),
    "providerAccountId" TEXT,
    "merchantId" TEXT,
    "operatingModel" TEXT,
    "product" TEXT,
    "productRef" TEXT,
    "configVersion" INTEGER,
    "captureMode" TEXT,
    "method" TEXT,
    "idempotencyKey" TEXT,
    "requestHash" TEXT,
    "nextAction" JSONB,

    CONSTRAINT "PaymentIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentMethodToken" (
    "id" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "ownerRef" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "providerTokenRef" TEXT NOT NULL,
    "methodFamily" TEXT NOT NULL DEFAULT 'card',
    "dependantId" TEXT,
    "merchantId" TEXT,
    "brand" TEXT,
    "last4" TEXT,
    "expMonth" INTEGER,
    "expYear" INTEGER,
    "mitAllowed" BOOLEAN NOT NULL DEFAULT false,
    "consentRef" TEXT,
    "consentAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,

    CONSTRAINT "PaymentMethodToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payout" (
    "id" TEXT NOT NULL,
    "payoutRef" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "commissionDeductedMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "periodKey" TEXT NOT NULL,
    "paymentRefs" JSONB NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failureCode" TEXT,
    "rail" TEXT,
    "railBatchRef" TEXT,
    "railRef" TEXT,
    "beneficiaryRef" TEXT,
    "providerAccountId" TEXT,

    CONSTRAINT "Payout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PharmacyCart" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "pharmacyId" TEXT,
    "registrationId" TEXT,
    "items" JSONB NOT NULL,
    "deliveryMethod" TEXT,
    "deliveryAddress" JSONB,
    "prescriptionRecordId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PharmacyCart_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PharmacyOrder" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "pharmacyId" TEXT NOT NULL,
    "registrationId" TEXT,
    "status" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "subtotalMinor" INTEGER NOT NULL,
    "deliveryFeeMinor" INTEGER NOT NULL DEFAULT 0,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "deliveryMethod" TEXT NOT NULL,
    "deliveryAddress" JSONB,
    "prescriptionRecordId" TEXT,
    "rxStatus" TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
    "partnerOrderId" TEXT,
    "paymentId" TEXT,
    "takeRateBps" INTEGER NOT NULL DEFAULT 0,
    "rateSnapshot" JSONB,
    "platformFeeMinor" INTEGER NOT NULL DEFAULT 0,
    "rejectionReason" TEXT,
    "readyAt" TIMESTAMP(3),
    "outForDeliveryAt" TIMESTAMP(3),
    "dispensedAt" TIMESTAMP(3),
    "settlement" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PharmacyOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PharmacySiteOrder" (
    "requestId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "quoteId" TEXT,
    "path" TEXT NOT NULL,
    "pharmacyBranchId" TEXT NOT NULL,
    "backendOrderId" TEXT,
    "ownerSub" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "guestSessionHash" TEXT,
    "contactPhoneHash" TEXT,
    "journey" JSONB NOT NULL,
    "stage" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3),
    "lines" JSONB NOT NULL,
    "rxItemCount" INTEGER NOT NULL DEFAULT 0,
    "quotedTotalMinor" INTEGER NOT NULL,
    "receiptNo" TEXT,
    "receiptClaimHash" TEXT,
    "claimedAt" TIMESTAMP(3),
    "reorderOf" TEXT,
    "source" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "lastBackendVersion" INTEGER NOT NULL DEFAULT -1,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PharmacySiteOrder_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "PharmacySiteQuote" (
    "quoteId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "actorKey" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "pharmacyBranchId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "areaRef" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "lines" JSONB NOT NULL,
    "rxItems" JSONB,
    "subtotalMinor" INTEGER NOT NULL,
    "feeMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "estimate" BOOLEAN NOT NULL DEFAULT false,
    "reorderOf" TEXT,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PharmacySiteQuote_pkey" PRIMARY KEY ("quoteId")
);

-- CreateTable
CREATE TABLE "PolicySetting" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "value" JSONB NOT NULL,
    "note" TEXT,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolicySetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductRegistration" (
    "product" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "secretEnc" TEXT NOT NULL,
    "webhookUrl" TEXT,
    "webhookSecretEnc" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastFetchedVersion" INTEGER NOT NULL DEFAULT 0,
    "lastFetchedAt" TIMESTAMP(3),
    "lastPushedVersion" INTEGER NOT NULL DEFAULT 0,
    "lastPushedAt" TIMESTAMP(3),
    "lastPushError" TEXT,

    CONSTRAINT "ProductRegistration_pkey" PRIMARY KEY ("product")
);

-- CreateTable
CREATE TABLE "ProfessionalCalendarEntry" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "orgRef" TEXT,
    "facilityId" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "blockedFrom" TIMESTAMP(3) NOT NULL,
    "blockedTo" TIMESTAMP(3) NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'HELD',
    "enforced" BOOLEAN NOT NULL DEFAULT true,
    "holdExpiresAt" TIMESTAMP(3),
    "privateTitle" TEXT,
    "resourceKey" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfessionalCalendarEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfessionalEarning" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'EXPECTED',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfessionalEarning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfessionalExternalCalendar" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "fixture" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CONNECTED',
    "lastSyncAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfessionalExternalCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfessionalFacilityHours" (
    "id" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "timezone" TEXT NOT NULL,

    CONSTRAINT "ProfessionalFacilityHours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfessionalFinanceGrant" (
    "sub" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfessionalFinanceGrant_pkey" PRIMARY KEY ("sub","orgRef")
);

-- CreateTable
CREATE TABLE "ProfessionalLink" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL DEFAULT '',
    "externalRef" TEXT NOT NULL,
    "requiresSync" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfessionalLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfessionalNotice" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfessionalNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfessionalNoticeRead" (
    "sub" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfessionalNoticeRead_pkey" PRIMARY KEY ("sub","key")
);

-- CreateTable
CREATE TABLE "ProfessionalOnCallLimit" (
    "facilityId" TEXT NOT NULL,
    "maxMinutesPer7d" INTEGER NOT NULL,
    "restAfterMinutes" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProfessionalOnCallLimit_pkey" PRIMARY KEY ("facilityId")
);

-- CreateTable
CREATE TABLE "ProfessionalProfile" (
    "practitionerId" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "bioEn" TEXT,
    "bioAr" TEXT,
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "consultationTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "showAffiliations" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfessionalProfile_pkey" PRIMARY KEY ("practitionerId")
);

-- CreateTable
CREATE TABLE "ProfessionalResourceLimit" (
    "facilityId" TEXT NOT NULL,
    "resourceKey" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,

    CONSTRAINT "ProfessionalResourceLimit_pkey" PRIMARY KEY ("facilityId","resourceKey")
);

-- CreateTable
CREATE TABLE "ProfessionalWorkingHours" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "facilityId" TEXT,
    "weekday" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "timezone" TEXT NOT NULL,

    CONSTRAINT "ProfessionalWorkingHours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfileViewDaily" (
    "providerId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "pushedAt" TIMESTAMP(3),

    CONSTRAINT "ProfileViewDaily_pkey" PRIMARY KEY ("providerId","date")
);

-- CreateTable
CREATE TABLE "Provider" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sourceVersion" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "nameEn" TEXT,
    "nameAr" TEXT,
    "clinicNameEn" TEXT,
    "clinicNameAr" TEXT,
    "specialty" TEXT,
    "subSpecialties" TEXT[],
    "languages" TEXT[],
    "gender" TEXT,
    "governorate" TEXT,
    "area" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "minFeeMinor" INTEGER,
    "maxFeeMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "acceptsDeposit" BOOLEAN NOT NULL DEFAULT false,
    "ratingAvg" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "ratingCount" INTEGER NOT NULL DEFAULT 0,
    "searchText" TEXT NOT NULL DEFAULT '',
    "raw" JSONB NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "profession" TEXT,
    "edition" TEXT,
    "careType" TEXT NOT NULL DEFAULT 'DOCTORS',
    "serviceLocations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "coverageDistricts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assignsClinician" BOOLEAN NOT NULL DEFAULT false,
    "verificationRegister" TEXT,
    "homeSurchargeMinor" INTEGER,
    "nextSlotAt" TIMESTAMP(3),
    "slotIndexedAt" TIMESTAMP(3),

    CONSTRAINT "Provider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderApplicantAssist" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "assistantSub" TEXT,
    "assistantName" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderApplicantAssist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderApplicantDocument" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "taskKey" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "scanVerdict" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "onBehalfOf" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersededAt" TIMESTAMP(3),

    CONSTRAINT "ProviderApplicantDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderApplicantDraft" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "setup" JSONB NOT NULL DEFAULT '{}',
    "answers" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 0,
    "applicationId" TEXT,
    "locale" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "ProviderApplicantDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderApplication" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "verticalsKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "verificationMode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "record" JSONB NOT NULL,
    "partnerConnectionId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderApplicationRequest" (
    "idempotencyKey" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderApplicationRequest_pkey" PRIMARY KEY ("idempotencyKey")
);

-- CreateTable
CREATE TABLE "ProviderAudit" (
    "id" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "provenance" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "errorCode" TEXT,
    "httpStatus" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT,
    "correlationId" TEXT,
    "vendorRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderBookingAttribution" (
    "bookingId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "commercialSource" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "branchId" TEXT,
    "hostAtBooking" TEXT,
    "campaign" JSONB NOT NULL DEFAULT '{}',
    "agreementVersion" TEXT NOT NULL,
    "directCommissionBps" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderBookingAttribution_pkey" PRIMARY KEY ("bookingId")
);

-- CreateTable
CREATE TABLE "ProviderDomainAudit" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "bindingId" TEXT,
    "host" TEXT,
    "event" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderDomainAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderDomainBinding" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "hostKey" TEXT,
    "origin" TEXT NOT NULL,
    "hostKind" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "primaryKey" TEXT,
    "state" TEXT NOT NULL,
    "dnsTarget" TEXT,
    "challenge" JSONB,
    "proofVerifiedAt" TIMESTAMP(3),
    "lastCheckAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "tls" JSONB NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "detachedAt" TIMESTAMP(3),
    "graceUntil" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderDomainBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderHealth" (
    "id" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "lastCheckAt" TIMESTAMP(3) NOT NULL,
    "lastOkAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderHealth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderIdempotency" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "vendorRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderIdempotency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderModeOverride" (
    "id" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "setBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderModeOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderOpsAgent" (
    "sub" TEXT NOT NULL,
    "skills" TEXT[],
    "maxOpen" INTEGER NOT NULL DEFAULT 25,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderOpsAgent_pkey" PRIMARY KEY ("sub")
);

-- CreateTable
CREATE TABLE "ProviderOpsCase" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "applicationId" TEXT,
    "orgRef" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "queue" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL DEFAULT '',
    "reasonCodes" TEXT[],
    "requiredAction" TEXT NOT NULL,
    "evidenceRefs" TEXT[],
    "riskTier" TEXT NOT NULL DEFAULT 'LOW',
    "priority" TEXT NOT NULL,
    "skill" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "assignee" TEXT,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "slaBreachedAt" TIMESTAMP(3),
    "slaPausedAt" TIMESTAMP(3),
    "escalationLevel" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL DEFAULT 'DETECTOR',
    "proposal" JSONB,
    "resolution" JSONB,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "ProviderOpsCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderOpsCaseEvent" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderOpsCaseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderOtp" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "refHash" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "state" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderOtp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSite" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "branchId" TEXT,
    "slug" TEXT NOT NULL,
    "publication" TEXT NOT NULL DEFAULT 'UNPUBLISHED',
    "publicationVersion" INTEGER NOT NULL DEFAULT 1,
    "entState" TEXT NOT NULL DEFAULT 'ACTIVE',
    "entCustomDomain" TEXT NOT NULL DEFAULT 'NONE',
    "entMaxCustomHosts" INTEGER NOT NULL DEFAULT 0,
    "entGraceUntil" TIMESTAMP(3),
    "marketplace" TEXT NOT NULL DEFAULT 'NONE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSiteEvent" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "revisionId" TEXT,
    "event" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSiteEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSiteHandoff" (
    "refHash" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "returnPath" TEXT NOT NULL,
    "boundSubHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSiteHandoff_pkey" PRIMARY KEY ("refHash")
);

-- CreateTable
CREATE TABLE "ProviderSiteLaunchRun" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "cohort" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "events" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ProviderSiteLaunchRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSiteLive" (
    "siteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "appliedPublicationVersion" INTEGER,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ProviderSiteLive_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "ProviderSiteRedirect" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSiteRedirect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSiteRevision" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'EDIT',
    "rollbackOfNumber" INTEGER,
    "baseNumber" INTEGER,
    "schemaVersion" INTEGER NOT NULL,
    "model" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "authorSub" TEXT NOT NULL,
    "reviewerSub" TEXT,
    "approvedHash" TEXT,
    "publisherSub" TEXT,
    "publishKey" TEXT,
    "note" TEXT,
    "openKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "ProviderSiteRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSiteRoleGrant" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "branchIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSiteRoleGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSiteSetting" (
    "siteId" TEXT NOT NULL,
    "separationOfDuties" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSiteSetting_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "ProviderSlotClaim" (
    "id" TEXT NOT NULL,
    "slotKey" TEXT,
    "channel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "ProviderSlotClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSlugQuarantine" (
    "slug" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "redirectUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSlugQuarantine_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "ProviderSlugReservation" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "slugKey" TEXT,
    "purposeKey" TEXT,
    "idempotencyKey" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "hardExpiresAt" TIMESTAMP(3) NOT NULL,
    "extensions" INTEGER NOT NULL DEFAULT 0,
    "reminderSentAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSlugReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSlugReview" (
    "slug" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSlugReview_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "ProviderSuccessNudge" (
    "id" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "communicationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSuccessNudge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSuccessPreference" (
    "orgRef" TEXT NOT NULL,
    "consent" BOOLEAN NOT NULL DEFAULT false,
    "consentSource" TEXT,
    "consentAt" TIMESTAMP(3),
    "optedOutAt" TIMESTAMP(3),
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSuccessPreference_pkey" PRIMARY KEY ("orgRef")
);

-- CreateTable
CREATE TABLE "ProviderSuccessSignal" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "cohort" TEXT NOT NULL,
    "detail" JSONB,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "nudges" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProviderSuccessSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderVerificationCheck" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectRef" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "recommendation" TEXT,
    "provenance" TEXT,
    "checkRef" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderVerificationCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderWebhookReceipt" (
    "id" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "tenantId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderWebhookReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProvisioningRun" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "vertical" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "templateVersion" INTEGER NOT NULL,
    "templateHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "errorCode" TEXT,
    "enterpriseId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ProvisioningRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProvisioningStep" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "ord" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "externalRef" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ProvisioningStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PspSetting" (
    "psp" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT '*',
    "settings" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PspSetting_pkey" PRIMARY KEY ("psp","market")
);

-- CreateTable
CREATE TABLE "PspSettlementFile" (
    "id" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "totals" JSONB,
    "mode" TEXT NOT NULL DEFAULT 'live',
    "importedBy" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PspSettlementFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PspSettlementLine" (
    "id" TEXT NOT NULL,
    "psp" TEXT NOT NULL,
    "pspRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "feeMinor" INTEGER NOT NULL DEFAULT 0,
    "date" DATE NOT NULL,
    "matched" BOOLEAN NOT NULL DEFAULT false,
    "fileId" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "payoutRef" TEXT,

    CONSTRAINT "PspSettlementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaAgreement" (
    "id" TEXT NOT NULL,
    "agreementKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "providerPartyRef" TEXT NOT NULL,
    "payerPartyRef" TEXT NOT NULL,
    "partnerKind" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "feeType" TEXT NOT NULL,
    "coveredSources" TEXT[],
    "coveredProcedures" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "basisComponents" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "terms" JSONB NOT NULL,
    "signedDocumentRef" TEXT NOT NULL,
    "signedDocumentHash" TEXT NOT NULL,
    "legalApprovalRef" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RaDispute" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "feeId" TEXT,
    "raisedByOrgRef" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "ownerSub" TEXT,
    "reviewDueAt" TIMESTAMP(3) NOT NULL,
    "raisedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RaDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RadiologySiteCentre" (
    "siteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "facilityId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "linkedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadiologySiteCentre_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "RadiologySiteRecord" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "status" TEXT,
    "data" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadiologySiteRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateTable
CREATE TABLE "ReconciliationRun" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "discrepancies" JSONB NOT NULL,
    "stats" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReconciliationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordAccessEvent" (
    "id" TEXT NOT NULL,
    "ownerSub" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "actorSub" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "grantId" TEXT,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "code" TEXT,
    "recordId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecordAccessEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordShareConsent" (
    "sub" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordShareConsent_pkey" PRIMARY KEY ("sub","scope")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "idempotencyKey" TEXT NOT NULL,
    "pspRefundRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failureCode" TEXT,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundDestinationChoice" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "refundId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "choice" TEXT NOT NULL,
    "chosenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,

    CONSTRAINT "RefundDestinationChoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistryAffiliation" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "validFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validTo" TIMESTAMP(3),
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegistryAffiliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistryBranch" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "facilityId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Cairo',
    "address" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "mergedIntoId" TEXT,
    "createdBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegistryBranch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistryFacility" (
    "id" TEXT NOT NULL,
    "parentId" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "kind" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "licenceAuthority" TEXT NOT NULL,
    "licenceNumber" TEXT NOT NULL,
    "licenceValidTo" TIMESTAMP(3),
    "procedureCapabilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "organizationId" TEXT,
    "mergedIntoId" TEXT,

    CONSTRAINT "RegistryFacility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistryPractitioner" (
    "id" TEXT NOT NULL,
    "accountSub" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "specialty" TEXT NOT NULL,
    "licenceAuthority" TEXT NOT NULL,
    "licenceNumber" TEXT NOT NULL,
    "licenceValidTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "profession" TEXT NOT NULL DEFAULT 'PHYSICIAN',
    "displayName" TEXT,
    "subSpecialties" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mergedIntoId" TEXT,
    "titles" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "RegistryPractitioner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistryPrivilege" (
    "id" TEXT NOT NULL,
    "affiliationId" TEXT NOT NULL,
    "procedureId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "validFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validTo" TIMESTAMP(3),
    "grantedBy" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegistryPrivilege_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReliabilityBadgeGrant" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReliabilityBadgeGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReliabilityConfig" (
    "market" TEXT NOT NULL,
    "windowBookings" INTEGER NOT NULL DEFAULT 10,
    "windowMonths" INTEGER NOT NULL DEFAULT 12,
    "newPatientMinBookings" INTEGER NOT NULL DEFAULT 3,
    "lateCancelHours" JSONB NOT NULL,
    "depositNoShowThreshold" INTEGER NOT NULL DEFAULT 2,
    "depositAmountMinor" INTEGER NOT NULL DEFAULT 0,
    "badgeMinAttended" INTEGER NOT NULL DEFAULT 5,
    "shareAcrossProviders" BOOLEAN NOT NULL DEFAULT true,
    "wording" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReliabilityConfig_pkey" PRIMARY KEY ("market")
);

-- CreateTable
CREATE TABLE "ReliabilityDispute" (
    "id" TEXT NOT NULL,
    "factId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolutionReason" TEXT,
    "resolvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "ReliabilityDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReliabilityFact" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "providerType" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "excuseCode" TEXT,
    "excusedBy" TEXT,
    "excusedAt" TIMESTAMP(3),
    "purpose" TEXT NOT NULL DEFAULT 'BOOKING_PROTECTION',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReliabilityFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplicaRecord" (
    "model" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "sourceDb" TEXT NOT NULL,
    "version" BIGINT NOT NULL,
    "payload" JSONB NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReplicaRecord_pkey" PRIMARY KEY ("model","recordId")
);

-- CreateTable
CREATE TABLE "Review" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "kiorlyAppointmentId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "text" TEXT,
    "status" TEXT NOT NULL DEFAULT 'VISIBLE',
    "moderationFlags" JSONB,
    "clinicReply" TEXT,
    "editableUntil" TIMESTAMP(3) NOT NULL,
    "syncStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "providerType" TEXT NOT NULL DEFAULT 'CLINIC_DOCTOR',
    "source" TEXT NOT NULL DEFAULT 'KIORLY_BOOKING',
    "orgRef" TEXT,
    "dimensions" JSONB,
    "configVersion" INTEGER,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "recommendNps" INTEGER,
    "authorLabel" TEXT,
    "locale" TEXT,
    "commentState" TEXT NOT NULL DEFAULT 'NONE',
    "countsInRating" BOOLEAN NOT NULL DEFAULT true,
    "replyAt" TIMESTAMP(3),
    "reportCount" INTEGER NOT NULL DEFAULT 0,
    "surveyResponseId" TEXT,

    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardLedgerEntry" (
    "id" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "idempotencyKey" TEXT NOT NULL,
    "ruleVersionId" TEXT NOT NULL,
    "bookingId" TEXT,
    "payLinkId" TEXT,
    "relationshipId" TEXT,
    "reasonCode" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "refundId" TEXT,

    CONSTRAINT "RewardLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardLot" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "amountMinor" INTEGER NOT NULL,
    "couponCodeHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "ruleVersionId" TEXT NOT NULL,
    "relationshipId" TEXT,
    "campaignId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ownerSub" TEXT,
    "householdId" TEXT,
    "funding" TEXT NOT NULL DEFAULT 'PLATFORM_MARKETING',
    "scope" JSONB NOT NULL DEFAULT '{}',
    "qualifyingBookingId" TEXT,
    "couponCodeSealed" TEXT,
    "couponRevealedAt" TIMESTAMP(3),
    "issuedBy" TEXT NOT NULL DEFAULT 'system',
    "reasonCode" TEXT,

    CONSTRAINT "RewardLot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SafetyAlert" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "eventId" TEXT,
    "bookingId" TEXT,
    "clinicId" TEXT NOT NULL,
    "appointmentId" TEXT,
    "kind" TEXT NOT NULL,
    "district" TEXT,
    "deliverTo" TEXT[],
    "raisedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliverWithinSeconds" INTEGER NOT NULL DEFAULT 60,
    "deliveredAt" TIMESTAMP(3),
    "deliveryMode" TEXT,
    "deliveryRef" TEXT,
    "deliveryError" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RAISED',
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "escalatedAt" TIMESTAMP(3),
    "escalatedBy" TEXT,
    "escalationLevel" INTEGER NOT NULL DEFAULT 0,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SafetyAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SafetyAlertAction" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SafetyAlertAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoQualityReport" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "pageKey" TEXT NOT NULL,
    "templateKind" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "failedChecks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contentHash" TEXT NOT NULL,

    CONSTRAINT "SeoQualityReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeoSettingVersion" (
    "id" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "checksum" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "SeoSettingVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SharedRecord" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "clinicId" TEXT,
    "kiorlyPatientId" TEXT,
    "dependantId" TEXT,
    "sourceRef" TEXT,
    "sourceEventId" TEXT,
    "title" TEXT,
    "payloadEnc" TEXT,
    "signedAt" TIMESTAMP(3),
    "storageKey" TEXT,
    "fileName" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "rxTokensRevokedAt" TIMESTAMP(3),
    "rxState" TEXT,
    "rxStateAt" TIMESTAMP(3),
    "verifyStatus" TEXT,
    "verifyRef" TEXT,
    "reportVersion" INTEGER,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SharedRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SitePlanSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SitePlanSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "SponsoredPromotionProjection" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "promotionId" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL DEFAULT '',
    "nameEn" TEXT NOT NULL DEFAULT '',
    "patientCopyAr" TEXT NOT NULL DEFAULT '',
    "patientCopyEn" TEXT NOT NULL DEFAULT '',
    "scope" JSONB NOT NULL DEFAULT '{}',
    "discount" JSONB NOT NULL DEFAULT '{}',
    "eligibility" JSONB NOT NULL DEFAULT '{}',
    "budgetCapMinor" BIGINT NOT NULL DEFAULT 0,
    "fundingMode" TEXT NOT NULL DEFAULT 'WALLET_ONLY',
    "referencePriceMinor" INTEGER NOT NULL DEFAULT 0,
    "contentHash" TEXT NOT NULL DEFAULT '',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "lastEventAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SponsoredPromotionProjection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubscriptionCreditLedgerEntry" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'DOWNGRADE_UNUSED_VALUE',
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "policyVersion" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "fromPlanId" TEXT NOT NULL,
    "toPlanId" TEXT NOT NULL,
    "periodInterval" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "remainingMs" BIGINT NOT NULL,
    "periodMs" BIGINT NOT NULL,
    "fromPlanPriceMinor" INTEGER NOT NULL,
    "toPlanPriceMinor" INTEGER NOT NULL,
    "paidMinor" INTEGER NOT NULL,
    "oldPlanUnusedMinor" INTEGER NOT NULL,
    "newPlanUnusedMinor" INTEGER NOT NULL,
    "creditMinor" INTEGER NOT NULL,
    "rounding" TEXT NOT NULL DEFAULT 'HALF_UP_MINOR_UNIT',
    "ledgerOnly" BOOLEAN NOT NULL DEFAULT true,
    "cashWithdrawalAllowed" BOOLEAN NOT NULL DEFAULT false,
    "sourceInvoiceRef" TEXT NOT NULL,
    "reason" TEXT,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionCreditLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalActorScope" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurgicalActorScope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalCase" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "orgRef" TEXT,
    "patientSub" TEXT,
    "patientDisplayRef" TEXT,
    "procedureId" TEXT,
    "operatingModel" TEXT NOT NULL DEFAULT 'MEDICAL_ONLY',
    "journeyStatus" TEXT NOT NULL DEFAULT 'INQUIRY_CREATED',
    "domainStates" JSONB NOT NULL DEFAULT '{}',
    "coordinatorRef" TEXT,
    "facilityRef" TEXT,
    "clinicianRef" TEXT,
    "clinicalConsentRecorded" BOOLEAN NOT NULL DEFAULT false,
    "medicalReadiness" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "preferredLanguage" TEXT NOT NULL DEFAULT 'ar',
    "clinicOperationExternalRef" TEXT,
    "secondOpinionOfCaseId" TEXT,
    "interpreterLanguage" TEXT,
    "interpreterStatus" TEXT NOT NULL DEFAULT 'NONE',
    "dischargeCarePlanJson" JSONB NOT NULL DEFAULT '{}',
    "intakeJson" JSONB NOT NULL DEFAULT '{}',
    "clinicalEvidenceJson" JSONB NOT NULL DEFAULT '{}',
    "clinicalConsentJson" JSONB NOT NULL DEFAULT '{}',
    "legacyUnverifiedJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalProcedure" (
    "id" TEXT NOT NULL,
    "procedureId" TEXT NOT NULL,
    "specialty" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL DEFAULT '',
    "descriptionAr" TEXT NOT NULL DEFAULT '',
    "complexity" TEXT NOT NULL DEFAULT 'MODERATE',
    "publicationStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "marketsEnabled" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "categoryApprovedByMarket" JSONB NOT NULL DEFAULT '{}',
    "facilityRequirements" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "privilegeRequirements" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "clinicalReviewBy" TEXT,
    "clinicalReviewedAt" TIMESTAMP(3),
    "draftedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalProcedure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurgicalQuotation" (
    "id" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "templateVersion" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "patientPayableMinor" INTEGER NOT NULL DEFAULT 0,
    "depositRequiredMinor" INTEGER NOT NULL DEFAULT 0,
    "linesJson" JSONB NOT NULL DEFAULT '[]',
    "frozen" BOOLEAN NOT NULL DEFAULT false,
    "medicalApprovalBy" TEXT,
    "validUntil" TIMESTAMP(3),
    "issuedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "quoteHash" TEXT,
    "issuedBySub" TEXT,
    "acceptedBySub" TEXT,
    "acceptedAs" TEXT,
    "acceptedHash" TEXT,
    "expiredAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "supersedesQuotationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurgicalQuotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurveyResponse" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "orgRef" TEXT NOT NULL,
    "surveyRef" TEXT NOT NULL,
    "nps" INTEGER NOT NULL,
    "commentEnc" TEXT,
    "answeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "SurveyResponse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeleSession" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "videoProvider" TEXT NOT NULL DEFAULT 'mock',
    "roomName" TEXT NOT NULL,
    "scheduledStartsAt" TIMESTAMP(3) NOT NULL,
    "patientJoinedAt" TIMESTAMP(3),
    "clinicianJoinedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "durationSec" INTEGER,
    "consultFeeMinor" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeleSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAgency" (
    "id" TEXT NOT NULL,
    "orgRef" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "country" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "licenceAuthority" TEXT NOT NULL,
    "licenceNumber" TEXT NOT NULL,
    "licenceScope" TEXT NOT NULL DEFAULT '',
    "licenceValidTo" TIMESTAMP(3),
    "insuranceEvidenceRef" TEXT,
    "agreementRef" TEXT,
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceMarkets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "destinations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "services" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportContact" TEXT NOT NULL DEFAULT '',
    "operatingMode" TEXT NOT NULL DEFAULT 'STANDALONE',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "statusReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "entitlementRevokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelAgency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAgencyMember" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "addedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelAgencyMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelAgreement" (
    "id" TEXT NOT NULL,
    "agreementRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "agencyId" TEXT NOT NULL,
    "counterpartyKind" TEXT NOT NULL,
    "counterpartyId" TEXT NOT NULL,
    "coversPractitionerServices" BOOLEAN NOT NULL DEFAULT false,
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "procedureIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priceTermsJson" JSONB NOT NULL DEFAULT '{}',
    "settlementSchedule" TEXT NOT NULL DEFAULT '',
    "cancellationPolicy" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "proposedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "endedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelSupplierContract" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "serviceScope" TEXT NOT NULL,
    "ratesJson" JSONB NOT NULL DEFAULT '[]',
    "availabilityRules" TEXT NOT NULL DEFAULT '',
    "paymentTerms" TEXT NOT NULL DEFAULT '',
    "cancellationTerms" TEXT NOT NULL DEFAULT '',
    "slaTerms" TEXT NOT NULL DEFAULT '',
    "liabilityTerms" TEXT NOT NULL DEFAULT '',
    "documentRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelSupplierContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerticalBooking" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "product" TEXT NOT NULL,
    "registrationId" TEXT,
    "orgRef" TEXT NOT NULL,
    "providerName" TEXT NOT NULL,
    "serviceRef" TEXT NOT NULL,
    "serviceName" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "holdRef" TEXT NOT NULL,
    "holdId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "bookingRef" TEXT,
    "depositRequiredMinor" INTEGER,
    "currency" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VerticalBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerticalFormReceipt" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "product" TEXT NOT NULL,
    "registrationId" TEXT,
    "orgRef" TEXT NOT NULL,
    "templateRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "submissionId" TEXT NOT NULL,
    "answersSha256" TEXT NOT NULL,
    "score" INTEGER,
    "scoreMax" INTEGER,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerticalFormReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerticalPlanAcceptance" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "product" TEXT NOT NULL,
    "registrationId" TEXT,
    "orgRef" TEXT NOT NULL,
    "planRef" TEXT NOT NULL,
    "planVersion" INTEGER NOT NULL,
    "estimateSha256" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerticalPlanAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WaitlistEntry" (
    "id" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "dependantId" TEXT,
    "providerId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "clinicianId" TEXT NOT NULL,
    "tenantId" TEXT,
    "typeId" TEXT NOT NULL,
    "preferredFrom" TIMESTAMP(3),
    "preferredTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "replacesBookingId" TEXT,

    CONSTRAINT "WaitlistEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WaitlistOffer" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OFFERED',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "bookingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'KIORLY',
    "clinicOfferId" TEXT,

    CONSTRAINT "WaitlistOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookReceipt" (
    "eventId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'kiorly',
    "type" TEXT NOT NULL,
    "aggregateId" TEXT,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "error" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "WebhookReceipt_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "WhatsappContactWindow" (
    "market" TEXT NOT NULL DEFAULT 'EG',
    "addressHash" TEXT NOT NULL,
    "lastInboundAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsappContactWindow_pkey" PRIMARY KEY ("market","addressHash")
);

-- CreateTable
CREATE TABLE "WhatsappTemplate" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "metaName" TEXT NOT NULL,
    "metaTemplateId" TEXT,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "quality" TEXT,
    "reason" TEXT,
    "submittedAt" TIMESTAMP(3),
    "statusAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsappTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WidgetRegistration" (
    "id" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "orgRef" TEXT NOT NULL,
    "orgSlug" TEXT,
    "origins" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WidgetRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowOpsTask" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowOpsTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkforceIdentity" (
    "id" TEXT NOT NULL,
    "accountSub" TEXT,
    "market" TEXT NOT NULL DEFAULT 'EG',
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "mergedIntoId" TEXT,
    "createdBy" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkforceIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountSanction_sub_status_idx" ON "AccountSanction"("sub", "status");

-- CreateIndex
CREATE INDEX "AccountSanction_status_idx" ON "AccountSanction"("status");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_name_createdAt_idx" ON "AnalyticsEvent"("name", "createdAt");

-- CreateIndex
CREATE INDEX "ApprovalAudit_ticketId_idx" ON "ApprovalAudit"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalRecord_ticketNo_key" ON "ApprovalRecord"("ticketNo");

-- CreateIndex
CREATE INDEX "ApprovalRecord_subjectKey_status_idx" ON "ApprovalRecord"("subjectKey", "status");

-- CreateIndex
CREATE INDEX "ApprovalRecord_approvedOn_idx" ON "ApprovalRecord"("approvedOn");

-- CreateIndex
CREATE UNIQUE INDEX "AuditChainCheckpoint_orgId_seq_key" ON "AuditChainCheckpoint"("orgId", "seq");

-- CreateIndex
CREATE INDEX "AuditLog_resource_resourceId_idx" ON "AuditLog"("resource", "resourceId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_sid_key" ON "AuthSession"("sid");

-- CreateIndex
CREATE INDEX "AuthSession_sub_idx" ON "AuthSession"("sub");

-- CreateIndex
CREATE INDEX "BookingEvent_bookingId_createdAt_idx" ON "BookingEvent"("bookingId", "createdAt");

-- CreateIndex
CREATE INDEX "BookingIntent_sub_status_idx" ON "BookingIntent"("sub", "status");

-- CreateIndex
CREATE INDEX "BookingIntent_status_updatedAt_idx" ON "BookingIntent"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "BookingIntent_kiorlyAppointmentId_idx" ON "BookingIntent"("kiorlyAppointmentId");

-- CreateIndex
CREATE INDEX "BookingIntent_serviceLocation_status_idx" ON "BookingIntent"("serviceLocation", "status");

-- CreateIndex
CREATE INDEX "BookingIntent_carePlanId_idx" ON "BookingIntent"("carePlanId");

-- CreateIndex
CREATE INDEX "BookingVisitAddress_maskAfter_maskedAt_idx" ON "BookingVisitAddress"("maskAfter", "maskedAt");

-- CreateIndex
CREATE INDEX "CareFamilyGrant_ownerSub_status_idx" ON "CareFamilyGrant"("ownerSub", "status");

-- CreateIndex
CREATE INDEX "CareFamilyGrant_memberSub_status_idx" ON "CareFamilyGrant"("memberSub", "status");

-- CreateIndex
CREATE INDEX "CarePlanBooking_sub_status_idx" ON "CarePlanBooking"("sub", "status");

-- CreateIndex
CREATE INDEX "ChannelDeadLetter_status_nextAttemptAt_idx" ON "ChannelDeadLetter"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelDeadLetter_messageId_channel_key" ON "ChannelDeadLetter"("messageId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "ClinicSiteBooking_bookingId_key" ON "ClinicSiteBooking"("bookingId");

-- CreateIndex
CREATE INDEX "ClinicSiteBooking_siteId_ownerSub_idx" ON "ClinicSiteBooking"("siteId", "ownerSub");

-- CreateIndex
CREATE INDEX "ClinicSiteBooking_open_updatedAt_idx" ON "ClinicSiteBooking"("open", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClinicSiteBooking_siteId_requestKey_key" ON "ClinicSiteBooking"("siteId", "requestKey");

-- CreateIndex
CREATE INDEX "ClinicSiteQuote_siteId_createdAt_idx" ON "ClinicSiteQuote"("siteId", "createdAt");

-- CreateIndex
CREATE INDEX "ClinicSiteQuote_validUntil_idx" ON "ClinicSiteQuote"("validUntil");

-- CreateIndex
CREATE INDEX "CmsContentDocument_status_updatedAt_idx" ON "CmsContentDocument"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "CmsContentDocument_surface_type_idx" ON "CmsContentDocument"("surface", "type");

-- CreateIndex
CREATE UNIQUE INDEX "CmsContentDocument_type_slug_market_key" ON "CmsContentDocument"("type", "slug", "market");

-- CreateIndex
CREATE INDEX "CmsContentVersion_documentId_status_idx" ON "CmsContentVersion"("documentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CmsContentVersion_documentId_version_key" ON "CmsContentVersion"("documentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "CmsPublishRun_idempotencyKey_key" ON "CmsPublishRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CmsPublishRun_status_updatedAt_idx" ON "CmsPublishRun"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "CmsPublishRun_documentId_version_idx" ON "CmsPublishRun"("documentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "CmsPublishStaging_contentKey_key" ON "CmsPublishStaging"("contentKey");

-- CreateIndex
CREATE INDEX "CmsPublishStaging_surface_market_type_idx" ON "CmsPublishStaging"("surface", "market", "type");

-- CreateIndex
CREATE INDEX "CmsPublishStaging_documentId_version_idx" ON "CmsPublishStaging"("documentId", "version");

-- CreateIndex
CREATE INDEX "CmsPublishStaging_expiresAt_idx" ON "CmsPublishStaging"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionAttempt_idempotencyKey_key" ON "CommissionAttempt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommissionAttempt_runId_attemptNo_idx" ON "CommissionAttempt"("runId", "attemptNo");

-- CreateIndex
CREATE INDEX "CommissionAttempt_status_scheduledFor_idx" ON "CommissionAttempt"("status", "scheduledFor");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionClaim_chargeId_key" ON "CommissionClaim"("chargeId");

-- CreateIndex
CREATE INDEX "CommissionClaim_orgRef_collectionStatus_chargeStatus_idx" ON "CommissionClaim"("orgRef", "collectionStatus", "chargeStatus");

-- CreateIndex
CREATE INDEX "CommissionClaim_runId_idx" ON "CommissionClaim"("runId");

-- CreateIndex
CREATE INDEX "CommissionClaim_market_createdAt_idx" ON "CommissionClaim"("market", "createdAt");

-- CreateIndex
CREATE INDEX "CommissionExportAudit_actor_createdAt_idx" ON "CommissionExportAudit"("actor", "createdAt");

-- CreateIndex
CREATE INDEX "CommissionOrgRateLink_product_idx" ON "CommissionOrgRateLink"("product");

-- CreateIndex
CREATE INDEX "CommissionPolicy_scope_scopeRef_status_idx" ON "CommissionPolicy"("scope", "scopeRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPolicy_scope_scopeRef_version_key" ON "CommissionPolicy"("scope", "scopeRef", "version");

-- CreateIndex
CREATE INDEX "CommissionRatePolicy_scope_scopeRef_status_effectiveFrom_idx" ON "CommissionRatePolicy"("scope", "scopeRef", "status", "effectiveFrom");

-- CreateIndex
CREATE INDEX "CommissionRatePolicy_product_status_idx" ON "CommissionRatePolicy"("product", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionRatePolicy_scope_scopeRef_version_key" ON "CommissionRatePolicy"("scope", "scopeRef", "version");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionRun_idempotencyKey_key" ON "CommissionRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommissionRun_status_collectAt_idx" ON "CommissionRun"("status", "collectAt");

-- CreateIndex
CREATE INDEX "CommissionRun_market_createdAt_idx" ON "CommissionRun"("market", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionRun_orgRef_periodKey_key" ON "CommissionRun"("orgRef", "periodKey");

-- CreateIndex
CREATE INDEX "CommissionSavedMethod_orgRef_status_idx" ON "CommissionSavedMethod"("orgRef", "status");

-- CreateIndex
CREATE INDEX "CommissionTimeline_subjectType_subjectId_at_idx" ON "CommissionTimeline"("subjectType", "subjectId", "at");

-- CreateIndex
CREATE INDEX "CommissionTimeline_orgRef_at_idx" ON "CommissionTimeline"("orgRef", "at");

-- CreateIndex
CREATE INDEX "CommsNonce_seenAt_idx" ON "CommsNonce"("seenAt");

-- CreateIndex
CREATE INDEX "CommsSenderProfile_orgId_market_status_idx" ON "CommsSenderProfile"("orgId", "market", "status");

-- CreateIndex
CREATE INDEX "CommsTemplate_key_status_idx" ON "CommsTemplate"("key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommsTemplate_key_version_key" ON "CommsTemplate"("key", "version");

-- CreateIndex
CREATE INDEX "Communication_state_notBefore_idx" ON "Communication"("state", "notBefore");

-- CreateIndex
CREATE INDEX "Communication_orgId_createdAt_idx" ON "Communication"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "Communication_contactHashes_idx" ON "Communication" USING GIN ("contactHashes");

-- CreateIndex
CREATE UNIQUE INDEX "Communication_product_orgId_idempotencyKey_key" ON "Communication"("product", "orgId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "CommunicationAttempt_communicationId_idx" ON "CommunicationAttempt"("communicationId");

-- CreateIndex
CREATE INDEX "CommunicationAttempt_messageLogId_idx" ON "CommunicationAttempt"("messageLogId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationDedupe_orgId_recipientRef_purpose_key_key" ON "CommunicationDedupe"("orgId", "recipientRef", "purpose", "key");

-- CreateIndex
CREATE INDEX "CommunicationSuppression_addressHash_idx" ON "CommunicationSuppression"("addressHash");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationSuppression_market_channel_addressHash_key" ON "CommunicationSuppression"("market", "channel", "addressHash");

-- CreateIndex
CREATE INDEX "ConductReport_status_createdAt_idx" ON "ConductReport"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ConductReport_sub_idx" ON "ConductReport"("sub");

-- CreateIndex
CREATE INDEX "ConsentRecord_sub_purpose_createdAt_idx" ON "ConsentRecord"("sub", "purpose", "createdAt");

-- CreateIndex
CREATE INDEX "ConsentRecord_purpose_channel_createdAt_idx" ON "ConsentRecord"("purpose", "channel", "createdAt");

-- CreateIndex
CREATE INDEX "ContentTranslation_entity_entityKey_language_lifecycle_idx" ON "ContentTranslation"("entity", "entityKey", "language", "lifecycle");

-- CreateIndex
CREATE INDEX "ContentTranslation_lifecycle_entity_idx" ON "ContentTranslation"("lifecycle", "entity");

-- CreateIndex
CREATE UNIQUE INDEX "ContentTranslation_entity_entityKey_field_language_version_key" ON "ContentTranslation"("entity", "entityKey", "field", "language", "version");

-- CreateIndex
CREATE INDEX "ControlCenterJitGrant_granteeSub_expiresAt_idx" ON "ControlCenterJitGrant"("granteeSub", "expiresAt");

-- CreateIndex
CREATE INDEX "ControlCenterJitGrant_status_createdAt_idx" ON "ControlCenterJitGrant"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CorporateLead_referralRef_key" ON "CorporateLead"("referralRef");

-- CreateIndex
CREATE INDEX "CorporateLead_status_createdAt_idx" ON "CorporateLead"("status", "createdAt");

-- CreateIndex
CREATE INDEX "CorporateLead_source_status_idx" ON "CorporateLead"("source", "status");

-- CreateIndex
CREATE INDEX "CorporateLeadHistory_leadId_at_idx" ON "CorporateLeadHistory"("leadId", "at");

-- CreateIndex
CREATE INDEX "CustomerSuccessAccount_ownerSub_idx" ON "CustomerSuccessAccount"("ownerSub");

-- CreateIndex
CREATE INDEX "CustomerSuccessAccount_market_idx" ON "CustomerSuccessAccount"("market");

-- CreateIndex
CREATE INDEX "DataRequest_sub_idx" ON "DataRequest"("sub");

-- CreateIndex
CREATE INDEX "DentalLink_sub_revokedAt_idx" ON "DentalLink"("sub", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DentalLink_sub_orgRef_patientRef_key" ON "DentalLink"("sub", "orgRef", "patientRef");

-- CreateIndex
CREATE INDEX "DentalSitePurge_state_createdAt_idx" ON "DentalSitePurge"("state", "createdAt");

-- CreateIndex
CREATE INDEX "DentalSitePurge_organizationId_assetId_idx" ON "DentalSitePurge"("organizationId", "assetId");

-- CreateIndex
CREATE INDEX "DentalSiteQuote_siteId_createdAt_idx" ON "DentalSiteQuote"("siteId", "createdAt");

-- CreateIndex
CREATE INDEX "DentalSiteQuote_validUntil_idx" ON "DentalSiteQuote"("validUntil");

-- CreateIndex
CREATE UNIQUE INDEX "DentalSiteRequest_appointmentRef_key" ON "DentalSiteRequest"("appointmentRef");

-- CreateIndex
CREATE INDEX "DentalSiteRequest_siteId_ownerKey_idx" ON "DentalSiteRequest"("siteId", "ownerKey");

-- CreateIndex
CREATE INDEX "DentalSiteRequest_open_updatedAt_idx" ON "DentalSiteRequest"("open", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DentalSiteRequest_siteId_requestKey_key" ON "DentalSiteRequest"("siteId", "requestKey");

-- CreateIndex
CREATE INDEX "Dependant_guardianSub_idx" ON "Dependant"("guardianSub");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceToken_token_key" ON "DeviceToken"("token");

-- CreateIndex
CREATE INDEX "DeviceToken_sub_revokedAt_idx" ON "DeviceToken"("sub", "revokedAt");

-- CreateIndex
CREATE INDEX "EnterpriseOnboarding_parentOrgRef_idx" ON "EnterpriseOnboarding"("parentOrgRef");

-- CreateIndex
CREATE INDEX "EnterpriseUnit_enterpriseId_status_idx" ON "EnterpriseUnit"("enterpriseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseUnit_enterpriseId_unitRef_key" ON "EnterpriseUnit"("enterpriseId", "unitRef");

-- CreateIndex
CREATE INDEX "FamilyAuthority_holderSub_status_idx" ON "FamilyAuthority"("holderSub", "status");

-- CreateIndex
CREATE INDEX "FamilyAuthority_dependantId_status_idx" ON "FamilyAuthority"("dependantId", "status");

-- CreateIndex
CREATE INDEX "FamilyAuthority_grantId_idx" ON "FamilyAuthority"("grantId");

-- CreateIndex
CREATE INDEX "FamilyAuthority_ownerSub_status_idx" ON "FamilyAuthority"("ownerSub", "status");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyShare_tokenHash_key" ON "FamilyShare"("tokenHash");

-- CreateIndex
CREATE INDEX "FamilyShare_bookingId_status_idx" ON "FamilyShare"("bookingId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyShare_bookingId_phoneHash_key" ON "FamilyShare"("bookingId", "phoneHash");

-- CreateIndex
CREATE INDEX "FlagAudit_flagKey_createdAt_idx" ON "FlagAudit"("flagKey", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FlagValue_flagKey_scope_scopeId_key" ON "FlagValue"("flagKey", "scope", "scopeId");

-- CreateIndex
CREATE INDEX "FollowUpReminder_sub_status_dueAt_idx" ON "FollowUpReminder"("sub", "status", "dueAt");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_bookingId_policyVersionId_idx" ON "GrowthAttributionDecision"("bookingId", "policyVersionId");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_bookingId_idx" ON "GrowthAttributionDecision"("bookingId");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_market_createdAt_idx" ON "GrowthAttributionDecision"("market", "createdAt");

-- CreateIndex
CREATE INDEX "GrowthAttributionDecision_supersedesId_idx" ON "GrowthAttributionDecision"("supersedesId");

-- CreateIndex
CREATE INDEX "GrowthCampaign_market_status_idx" ON "GrowthCampaign"("market", "status");

-- CreateIndex
CREATE INDEX "GrowthCampaign_status_startsAt_idx" ON "GrowthCampaign"("status", "startsAt");

-- CreateIndex
CREATE INDEX "GrowthCampaign_status_endsAt_idx" ON "GrowthCampaign"("status", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthCampaign_market_key_key" ON "GrowthCampaign"("market", "key");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthCampaign_market_utmCampaign_key" ON "GrowthCampaign"("market", "utmCampaign");

-- CreateIndex
CREATE INDEX "GrowthCampaignApproval_campaignId_requestedAt_idx" ON "GrowthCampaignApproval"("campaignId", "requestedAt");

-- CreateIndex
CREATE INDEX "GrowthCampaignApproval_decision_requestedAt_idx" ON "GrowthCampaignApproval"("decision", "requestedAt");

-- CreateIndex
CREATE INDEX "GrowthCampaignCreative_campaignId_idx" ON "GrowthCampaignCreative"("campaignId");

-- CreateIndex
CREATE INDEX "GrowthCampaignStatusHistory_campaignId_at_idx" ON "GrowthCampaignStatusHistory"("campaignId", "at");

-- CreateIndex
CREATE INDEX "GrowthConfigVersion_kind_scope_scopeId_status_idx" ON "GrowthConfigVersion"("kind", "scope", "scopeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthConfigVersion_kind_scope_scopeId_version_key" ON "GrowthConfigVersion"("kind", "scope", "scopeId", "version");

-- CreateIndex
CREATE INDEX "GrowthJobRun_job_startedAt_idx" ON "GrowthJobRun"("job", "startedAt");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_stage_market_updatedAt_idx" ON "GrowthProviderProspect"("stage", "market", "updatedAt");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_ownerSub_stage_idx" ON "GrowthProviderProspect"("ownerSub", "stage");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_linkedOrgRef_idx" ON "GrowthProviderProspect"("linkedOrgRef");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_source_stage_idx" ON "GrowthProviderProspect"("source", "stage");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_importBatchRef_idx" ON "GrowthProviderProspect"("importBatchRef");

-- CreateIndex
CREATE INDEX "GrowthProviderProspect_displayName_idx" ON "GrowthProviderProspect"("displayName");

-- CreateIndex
CREATE INDEX "GrowthProviderProspectHistory_prospectId_at_idx" ON "GrowthProviderProspectHistory"("prospectId", "at");

-- CreateIndex
CREATE INDEX "GrowthRevenueFact_occurredAt_idx" ON "GrowthRevenueFact"("occurredAt");

-- CreateIndex
CREATE INDEX "GrowthRevenueFact_bookingId_idx" ON "GrowthRevenueFact"("bookingId");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthRevenueFact_kind_chargeId_status_key" ON "GrowthRevenueFact"("kind", "chargeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthSlug_market_entityType_slug_key" ON "GrowthSlug"("market", "entityType", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "GrowthSlug_market_entityType_entityId_key" ON "GrowthSlug"("market", "entityType", "entityId");

-- CreateIndex
CREATE INDEX "GrowthVisitorConsent_createdAt_idx" ON "GrowthVisitorConsent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityAccountClaim_tokenHash_key" ON "IdentityAccountClaim"("tokenHash");

-- CreateIndex
CREATE INDEX "IdentityAccountClaim_practitionerId_status_idx" ON "IdentityAccountClaim"("practitionerId", "status");

-- CreateIndex
CREATE INDEX "IdentityAccountDispute_status_createdAt_idx" ON "IdentityAccountDispute"("status", "createdAt");

-- CreateIndex
CREATE INDEX "IdentityAccountDispute_practitionerId_idx" ON "IdentityAccountDispute"("practitionerId");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityChangeEvent_subjectType_subjectId_version_key" ON "IdentityChangeEvent"("subjectType", "subjectId", "version");

-- CreateIndex
CREATE INDEX "IdentityCredential_subjectKind_subjectId_idx" ON "IdentityCredential"("subjectKind", "subjectId");

-- CreateIndex
CREATE INDEX "IdentityCredential_type_issuer_number_market_idx" ON "IdentityCredential"("type", "issuer", "number", "market");

-- CreateIndex
CREATE INDEX "IdentityDispute_status_entityType_idx" ON "IdentityDispute"("status", "entityType");

-- CreateIndex
CREATE INDEX "IdentityDispute_entityType_entityId_idx" ON "IdentityDispute"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "IdentityDuplicateCandidate_status_entityType_idx" ON "IdentityDuplicateCandidate"("status", "entityType");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityDuplicateCandidate_entityType_aId_bId_key" ON "IdentityDuplicateCandidate"("entityType", "aId", "bId");

-- CreateIndex
CREATE INDEX "IdentityMapping_entityType_canonicalId_idx" ON "IdentityMapping"("entityType", "canonicalId");

-- CreateIndex
CREATE INDEX "IdentityMapping_product_localId_idx" ON "IdentityMapping"("product", "localId");

-- CreateIndex
CREATE INDEX "IdentityMergeRecord_entityType_sourceId_idx" ON "IdentityMergeRecord"("entityType", "sourceId");

-- CreateIndex
CREATE INDEX "IdentityMergeRecord_entityType_targetId_idx" ON "IdentityMergeRecord"("entityType", "targetId");

-- CreateIndex
CREATE INDEX "IdentityMigrationItem_runId_decision_idx" ON "IdentityMigrationItem"("runId", "decision");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityNotice_dedupeKey_key" ON "IdentityNotice"("dedupeKey");

-- CreateIndex
CREATE INDEX "IdentityNotice_recipientKind_recipientId_createdAt_idx" ON "IdentityNotice"("recipientKind", "recipientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityOrgUnit_organizationId_kind_code_key" ON "IdentityOrgUnit"("organizationId", "kind", "code");

-- CreateIndex
CREATE INDEX "IdentityProposal_status_entityType_idx" ON "IdentityProposal"("status", "entityType");

-- CreateIndex
CREATE INDEX "IdentityRegistration_entityType_entityId_idx" ON "IdentityRegistration"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "IdentityRegistration_lookup_idx" ON "IdentityRegistration"("entityType", "market", "authority", "valueNorm");

-- CreateIndex
CREATE INDEX "IdentityRelationship_sourceKind_sourceId_status_idx" ON "IdentityRelationship"("sourceKind", "sourceId", "status");

-- CreateIndex
CREATE INDEX "IdentityRelationship_targetKind_targetId_status_idx" ON "IdentityRelationship"("targetKind", "targetId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityReviewItem_dedupeKey_key" ON "IdentityReviewItem"("dedupeKey");

-- CreateIndex
CREATE INDEX "IdentityReviewItem_status_createdAt_idx" ON "IdentityReviewItem"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ImagingBooking_sub_status_idx" ON "ImagingBooking"("sub", "status");

-- CreateIndex
CREATE INDEX "ImagingBooking_referralId_idx" ON "ImagingBooking"("referralId");

-- CreateIndex
CREATE INDEX "ImagingFacilityDecisionRequest_facilityId_status_idx" ON "ImagingFacilityDecisionRequest"("facilityId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ImagingFacilityLink_facilityId_key" ON "ImagingFacilityLink"("facilityId");

-- CreateIndex
CREATE INDEX "ImagingFacilityLink_registrationId_idx" ON "ImagingFacilityLink"("registrationId");

-- CreateIndex
CREATE UNIQUE INDEX "ImagingFacilityRecord_facilityId_key" ON "ImagingFacilityRecord"("facilityId");

-- CreateIndex
CREATE INDEX "ImagingFacilityRecord_verification_idx" ON "ImagingFacilityRecord"("verification");

-- CreateIndex
CREATE INDEX "ImagingReferral_sub_status_idx" ON "ImagingReferral"("sub", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ImagingReferral_referralId_version_key" ON "ImagingReferral"("referralId", "version");

-- CreateIndex
CREATE INDEX "ImportBatch_status_idx" ON "ImportBatch"("status");

-- CreateIndex
CREATE INDEX "ImportBatch_orgId_idx" ON "ImportBatch"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "ImportCommitItem_idempotencyKey_key" ON "ImportCommitItem"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ImportCommitItem_batchId_entity_idx" ON "ImportCommitItem"("batchId", "entity");

-- CreateIndex
CREATE UNIQUE INDEX "ImportDecision_batchId_taskKey_key" ON "ImportDecision"("batchId", "taskKey");

-- CreateIndex
CREATE INDEX "ImportFile_batchId_idx" ON "ImportFile"("batchId");

-- CreateIndex
CREATE INDEX "ImportTask_batchId_status_severity_idx" ON "ImportTask"("batchId", "status", "severity");

-- CreateIndex
CREATE UNIQUE INDEX "ImportTask_batchId_key_key" ON "ImportTask"("batchId", "key");

-- CreateIndex
CREATE INDEX "InboundEventInbox_orgId_state_idx" ON "InboundEventInbox"("orgId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "InboundEventInbox_consumer_eventId_key" ON "InboundEventInbox"("consumer", "eventId");

-- CreateIndex
CREATE INDEX "InboxEvent_status_receivedAt_idx" ON "InboxEvent"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "InboxEvent_type_receivedAt_idx" ON "InboxEvent"("type", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboxEvent_consumer_eventId_key" ON "InboxEvent"("consumer", "eventId");

-- CreateIndex
CREATE INDEX "InternalStaffMember_brand_status_idx" ON "InternalStaffMember"("brand", "status");

-- CreateIndex
CREATE UNIQUE INDEX "InternalStaffMember_brand_workEmail_key" ON "InternalStaffMember"("brand", "workEmail");

-- CreateIndex
CREATE INDEX "KiorlyPatientLink_sub_idx" ON "KiorlyPatientLink"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "KiorlyPatientLink_sub_clinicId_kiorlyPatientId_key" ON "KiorlyPatientLink"("sub", "clinicId", "kiorlyPatientId");

-- CreateIndex
CREATE INDEX "KiorlyPlanPriceProposal_product_status_idx" ON "KiorlyPlanPriceProposal"("product", "status");

-- CreateIndex
CREATE INDEX "KiorlyPlanPriceProposal_planRef_marketCode_interval_status_idx" ON "KiorlyPlanPriceProposal"("planRef", "marketCode", "interval", "status");

-- CreateIndex
CREATE INDEX "LabBooking_sub_status_idx" ON "LabBooking"("sub", "status");

-- CreateIndex
CREATE INDEX "LabBooking_partnerOrderId_idx" ON "LabBooking"("partnerOrderId");

-- CreateIndex
CREATE INDEX "LabBooking_registrationId_idx" ON "LabBooking"("registrationId");

-- CreateIndex
CREATE INDEX "LabBooking_labOrderId_idx" ON "LabBooking"("labOrderId");

-- CreateIndex
CREATE INDEX "LabFacilityDecisionRequest_labId_status_idx" ON "LabFacilityDecisionRequest"("labId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "LabFacilityRecord_labId_key" ON "LabFacilityRecord"("labId");

-- CreateIndex
CREATE INDEX "LabFacilityRecord_verification_idx" ON "LabFacilityRecord"("verification");

-- CreateIndex
CREATE INDEX "LabOrder_sub_status_idx" ON "LabOrder"("sub", "status");

-- CreateIndex
CREATE INDEX "LabOrder_bookingId_idx" ON "LabOrder"("bookingId");

-- CreateIndex
CREATE UNIQUE INDEX "LabOrder_labOrderId_version_key" ON "LabOrder"("labOrderId", "version");

-- CreateIndex
CREATE INDEX "LabSiteHomeArea_labId_active_idx" ON "LabSiteHomeArea"("labId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteOrder_quoteId_key" ON "LabSiteOrder"("quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteOrder_bookingId_key" ON "LabSiteOrder"("bookingId");

-- CreateIndex
CREATE INDEX "LabSiteOrder_ownerSub_idx" ON "LabSiteOrder"("ownerSub");

-- CreateIndex
CREATE INDEX "LabSiteOrder_open_updatedAt_idx" ON "LabSiteOrder"("open", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteOrder_siteId_requestKey_key" ON "LabSiteOrder"("siteId", "requestKey");

-- CreateIndex
CREATE INDEX "LabSiteQuote_siteId_actorKey_idx" ON "LabSiteQuote"("siteId", "actorKey");

-- CreateIndex
CREATE INDEX "LabSiteRequest_siteId_state_idx" ON "LabSiteRequest"("siteId", "state");

-- CreateIndex
CREATE INDEX "LabSiteRequest_ownerSub_idx" ON "LabSiteRequest"("ownerSub");

-- CreateIndex
CREATE UNIQUE INDEX "LabSiteRequest_siteId_requestKey_key" ON "LabSiteRequest"("siteId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_ref_key" ON "Lead"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_idempotencyKey_key" ON "Lead"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Lead_status_createdAt_idx" ON "Lead"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_providerType_idx" ON "Lead"("providerType");

-- CreateIndex
CREATE INDEX "Lead_market_idx" ON "Lead"("market");

-- CreateIndex
CREATE INDEX "Lead_mode_idx" ON "Lead"("mode");

-- CreateIndex
CREATE INDEX "Lead_intent_idx" ON "Lead"("intent");

-- CreateIndex
CREATE INDEX "Lead_ownerSub_idx" ON "Lead"("ownerSub");

-- CreateIndex
CREATE INDEX "Lead_phoneHash_idx" ON "Lead"("phoneHash");

-- CreateIndex
CREATE INDEX "Lead_emailHash_idx" ON "Lead"("emailHash");

-- CreateIndex
CREATE INDEX "Lead_isTest_idx" ON "Lead"("isTest");

-- CreateIndex
CREATE INDEX "Lead_createdAt_idx" ON "Lead"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LeadEnrolmentReveal_tokenHash_key" ON "LeadEnrolmentReveal"("tokenHash");

-- CreateIndex
CREATE INDEX "LeadEnrolmentReveal_requestId_status_idx" ON "LeadEnrolmentReveal"("requestId", "status");

-- CreateIndex
CREATE INDEX "LeadEnrolmentReveal_expiresAt_idx" ON "LeadEnrolmentReveal"("expiresAt");

-- CreateIndex
CREATE INDEX "LeadEvent_leadId_createdAt_idx" ON "LeadEvent"("leadId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LeadOnboardingRequest_leadId_key" ON "LeadOnboardingRequest"("leadId");

-- CreateIndex
CREATE INDEX "LeadOnboardingRequest_status_createdAt_idx" ON "LeadOnboardingRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "LeadOnboardingRequest_assigneeSub_idx" ON "LeadOnboardingRequest"("assigneeSub");

-- CreateIndex
CREATE INDEX "LedgerEntry_account_idx" ON "LedgerEntry"("account");

-- CreateIndex
CREATE INDEX "LedgerEntry_txId_idx" ON "LedgerEntry"("txId");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerTx_idempotencyKey_key" ON "LedgerTx"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "MarketOnboardingPlan_cc_key" ON "MarketOnboardingPlan"("cc");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionAccrual_facilityRef_createdAt_idx" ON "MarketplaceCommissionAccrual"("facilityRef", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionAccrual_bookingRef_createdAt_idx" ON "MarketplaceCommissionAccrual"("bookingRef", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionAccrual_ruleId_ruleVersion_idx" ON "MarketplaceCommissionAccrual"("ruleId", "ruleVersion");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceCommissionAccrual_eventKey_eventType_key" ON "MarketplaceCommissionAccrual"("eventKey", "eventType");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionRule_market_service_status_effectiveFr_idx" ON "MarketplaceCommissionRule"("market", "service", "status", "effectiveFrom");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionRule_scope_scopeRef_status_idx" ON "MarketplaceCommissionRule"("scope", "scopeRef", "status");

-- CreateIndex
CREATE INDEX "MarketplaceCommissionRule_status_proposedAt_idx" ON "MarketplaceCommissionRule"("status", "proposedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceCommissionRule_ruleKey_version_key" ON "MarketplaceCommissionRule"("ruleKey", "version");

-- CreateIndex
CREATE INDEX "MarketplaceRestriction_orgRef_liftedAt_idx" ON "MarketplaceRestriction"("orgRef", "liftedAt");

-- CreateIndex
CREATE INDEX "MasterOrganization_status_idx" ON "MasterOrganization"("status");

-- CreateIndex
CREATE UNIQUE INDEX "MasterOrganization_market_registrationAuthority_registratio_key" ON "MasterOrganization"("market", "registrationAuthority", "registrationNumber");

-- CreateIndex
CREATE INDEX "MasterOrganizationName_organizationId_idx" ON "MasterOrganizationName"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Message_dedupeKey_key" ON "Message"("dedupeKey");

-- CreateIndex
CREATE INDEX "Message_sub_createdAt_idx" ON "Message"("sub", "createdAt");

-- CreateIndex
CREATE INDEX "Message_status_scheduledFor_idx" ON "Message"("status", "scheduledFor");

-- CreateIndex
CREATE INDEX "MessageLog_channel_createdAt_idx" ON "MessageLog"("channel", "createdAt");

-- CreateIndex
CREATE INDEX "MessageLog_recipient_createdAt_idx" ON "MessageLog"("recipient", "createdAt");

-- CreateIndex
CREATE INDEX "MessageLog_status_createdAt_idx" ON "MessageLog"("status", "createdAt");

-- CreateIndex
CREATE INDEX "NurseLabRelay_partnerOrderId_idx" ON "NurseLabRelay"("partnerOrderId");

-- CreateIndex
CREATE INDEX "NurseLabRelay_clinicId_idx" ON "NurseLabRelay"("clinicId");

-- CreateIndex
CREATE INDEX "NursingSiteEvent_siteId_requestId_idx" ON "NursingSiteEvent"("siteId", "requestId");

-- CreateIndex
CREATE INDEX "NursingSiteQuote_siteId_createdAt_idx" ON "NursingSiteQuote"("siteId", "createdAt");

-- CreateIndex
CREATE INDEX "NursingSiteQuote_validUntil_idx" ON "NursingSiteQuote"("validUntil");

-- CreateIndex
CREATE INDEX "NursingSiteRequest_siteId_requesterSub_idx" ON "NursingSiteRequest"("siteId", "requesterSub");

-- CreateIndex
CREATE INDEX "NursingSiteRequest_siteId_open_idx" ON "NursingSiteRequest"("siteId", "open");

-- CreateIndex
CREATE INDEX "NursingSiteRequest_open_updatedAt_idx" ON "NursingSiteRequest"("open", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "NursingSiteRequest_siteId_requestKey_key" ON "NursingSiteRequest"("siteId", "requestKey");

-- CreateIndex
CREATE INDEX "NursingSiteStaff_siteScope_idx" ON "NursingSiteStaff"("siteScope");

-- CreateIndex
CREATE INDEX "NursingSiteVisit_requestId_seq_idx" ON "NursingSiteVisit"("requestId", "seq");

-- CreateIndex
CREATE INDEX "NursingSiteVisit_staffId_holding_blockFrom_idx" ON "NursingSiteVisit"("staffId", "holding", "blockFrom");

-- CreateIndex
CREATE INDEX "NursingSiteVisit_providerId_holding_blockFrom_idx" ON "NursingSiteVisit"("providerId", "holding", "blockFrom");

-- CreateIndex
CREATE UNIQUE INDEX "NursingSiteVisit_siteId_assignKey_key" ON "NursingSiteVisit"("siteId", "assignKey");

-- CreateIndex
CREATE INDEX "OnboardingConsultantProposal_draftId_status_idx" ON "OnboardingConsultantProposal"("draftId", "status");

-- CreateIndex
CREATE INDEX "OnboardingConsultantTurn_draftId_createdAt_idx" ON "OnboardingConsultantTurn"("draftId", "createdAt");

-- CreateIndex
CREATE INDEX "OnboardingConsultantTurn_sub_createdAt_idx" ON "OnboardingConsultantTurn"("sub", "createdAt");

-- CreateIndex
CREATE INDEX "OrganisationAttribute_releaseCohort_idx" ON "OrganisationAttribute"("releaseCohort");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_dedupeKey_key" ON "OutboxEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx" ON "OutboxEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_aggregateType_aggregateId_idx" ON "OutboxEvent"("aggregateType", "aggregateId");

-- CreateIndex
CREATE INDEX "PartnerConnection_status_idx" ON "PartnerConnection"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerConnection_kind_orgRef_key" ON "PartnerConnection"("kind", "orgRef");

-- CreateIndex
CREATE INDEX "PartnerEnrolment_status_expiresAt_idx" ON "PartnerEnrolment"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "PartnerFunnelMark_stage_firstAt_idx" ON "PartnerFunnelMark"("stage", "firstAt");

-- CreateIndex
CREATE INDEX "PartnerIntakeNonce_seenAt_idx" ON "PartnerIntakeNonce"("seenAt");

-- CreateIndex
CREATE INDEX "PartnerLead_status_createdAt_idx" ON "PartnerLead"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLead_kind_orgRef_key" ON "PartnerLead"("kind", "orgRef");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerRegistration_clientKey_key" ON "PartnerRegistration"("clientKey");

-- CreateIndex
CREATE INDEX "PartnerRegistration_kind_active_idx" ON "PartnerRegistration"("kind", "active");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCode_codeHash_key" ON "PartnershipCode"("codeHash");

-- CreateIndex
CREATE INDEX "PartnershipCode_programId_status_idx" ON "PartnershipCode"("programId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCodeRedemption_lotId_key" ON "PartnershipCodeRedemption"("lotId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCodeRedemption_idempotencyKey_key" ON "PartnershipCodeRedemption"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PartnershipCodeRedemption_programId_createdAt_idx" ON "PartnershipCodeRedemption"("programId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipCodeRedemption_programId_subHash_key" ON "PartnershipCodeRedemption"("programId", "subHash");

-- CreateIndex
CREATE INDEX "PartnershipProgram_status_endsAt_idx" ON "PartnershipProgram"("status", "endsAt");

-- CreateIndex
CREATE INDEX "PartnershipProgram_campaignId_idx" ON "PartnershipProgram"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnershipProgram_market_key_key" ON "PartnershipProgram"("market", "key");

-- CreateIndex
CREATE INDEX "PassportApproval_subjectSub_status_idx" ON "PassportApproval"("subjectSub", "status");

-- CreateIndex
CREATE INDEX "PassportApproval_providerOrgId_providerProduct_idx" ON "PassportApproval"("providerOrgId", "providerProduct");

-- CreateIndex
CREATE INDEX "PassportShareEvent_subjectSub_createdAt_idx" ON "PassportShareEvent"("subjectSub", "createdAt");

-- CreateIndex
CREATE INDEX "PassportShareGrant_subjectSub_revokedAt_idx" ON "PassportShareGrant"("subjectSub", "revokedAt");

-- CreateIndex
CREATE INDEX "PassportShareGrant_providerOrgId_providerProduct_subjectSub_idx" ON "PassportShareGrant"("providerOrgId", "providerProduct", "subjectSub");

-- CreateIndex
CREATE UNIQUE INDEX "PassportTokenIssue_jti_key" ON "PassportTokenIssue"("jti");

-- CreateIndex
CREATE INDEX "PassportTokenIssue_subjectSub_status_idx" ON "PassportTokenIssue"("subjectSub", "status");

-- CreateIndex
CREATE INDEX "PassportTokenIssue_expiresAt_idx" ON "PassportTokenIssue"("expiresAt");

-- CreateIndex
CREATE INDEX "PatientAddress_sub_deletedAt_idx" ON "PatientAddress"("sub", "deletedAt");

-- CreateIndex
CREATE INDEX "PatientInsuranceMembership_sub_idx" ON "PatientInsuranceMembership"("sub");

-- CreateIndex
CREATE INDEX "PatientInsuranceMembership_memberNumberHash_idx" ON "PatientInsuranceMembership"("memberNumberHash");

-- CreateIndex
CREATE UNIQUE INDEX "PatientProfile_sub_key" ON "PatientProfile"("sub");

-- CreateIndex
CREATE INDEX "PatientProfile_nationalIdHash_idx" ON "PatientProfile"("nationalIdHash");

-- CreateIndex
CREATE UNIQUE INDEX "PayFraudAssessment_attemptId_key" ON "PayFraudAssessment"("attemptId");

-- CreateIndex
CREATE INDEX "PayFraudAssessment_status_band_createdAt_idx" ON "PayFraudAssessment"("status", "band", "createdAt");

-- CreateIndex
CREATE INDEX "PayFraudAssessment_accountId_idx" ON "PayFraudAssessment"("accountId");

-- CreateIndex
CREATE INDEX "PayKillSwitch_target_liftedAt_idx" ON "PayKillSwitch"("target", "liftedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PayLinkIssue_idempotencyKey_key" ON "PayLinkIssue"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PayLinkIssue_organisationId_createdAt_idx" ON "PayLinkIssue"("organisationId", "createdAt");

-- CreateIndex
CREATE INDEX "PayLinkIssue_subjectId_idx" ON "PayLinkIssue"("subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "PayMatchSignal_dedupeKey_key" ON "PayMatchSignal"("dedupeKey");

-- CreateIndex
CREATE INDEX "PayMatchSignal_status_decision_createdAt_idx" ON "PayMatchSignal"("status", "decision", "createdAt");

-- CreateIndex
CREATE INDEX "PayMatchSignal_targetId_idx" ON "PayMatchSignal"("targetId");

-- CreateIndex
CREATE INDEX "PayRoutingDecision_paymentId_idx" ON "PayRoutingDecision"("paymentId");

-- CreateIndex
CREATE INDEX "PayRoutingDecision_createdAt_idx" ON "PayRoutingDecision"("createdAt");

-- CreateIndex
CREATE INDEX "PayWebhookInbox_state_nextAttemptAt_idx" ON "PayWebhookInbox"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "PayWebhookInbox_paymentRef_idx" ON "PayWebhookInbox"("paymentRef");

-- CreateIndex
CREATE UNIQUE INDEX "PayWebhookInbox_psp_eventId_key" ON "PayWebhookInbox"("psp", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_idempotencyKey_key" ON "PaymentAttempt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PaymentAttempt_state_startedAt_idx" ON "PaymentAttempt"("state", "startedAt");

-- CreateIndex
CREATE INDEX "PaymentAttempt_providerAccountId_startedAt_idx" ON "PaymentAttempt"("providerAccountId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_paymentId_seq_key" ON "PaymentAttempt"("paymentId", "seq");

-- CreateIndex
CREATE INDEX "PaymentDispute_paymentId_idx" ON "PaymentDispute"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentDispute_state_idx" ON "PaymentDispute"("state");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentDispute_psp_pspDisputeRef_key" ON "PaymentDispute"("psp", "pspDisputeRef");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_pspRef_key" ON "PaymentIntent"("pspRef");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_idempotencyKey_key" ON "PaymentIntent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PaymentIntent_bookingId_idx" ON "PaymentIntent"("bookingId");

-- CreateIndex
CREATE INDEX "PaymentIntent_clinicId_status_idx" ON "PaymentIntent"("clinicId", "status");

-- CreateIndex
CREATE INDEX "PaymentMethodToken_ownerKind_ownerRef_status_idx" ON "PaymentMethodToken"("ownerKind", "ownerRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentMethodToken_providerAccountId_providerTokenRef_key" ON "PaymentMethodToken"("providerAccountId", "providerTokenRef");

-- CreateIndex
CREATE UNIQUE INDEX "Payout_payoutRef_key" ON "Payout"("payoutRef");

-- CreateIndex
CREATE UNIQUE INDEX "Payout_clinicId_periodKey_key" ON "Payout"("clinicId", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "PharmacyCart_sub_key" ON "PharmacyCart"("sub");

-- CreateIndex
CREATE INDEX "PharmacyOrder_sub_status_idx" ON "PharmacyOrder"("sub", "status");

-- CreateIndex
CREATE INDEX "PharmacyOrder_partnerOrderId_idx" ON "PharmacyOrder"("partnerOrderId");

-- CreateIndex
CREATE INDEX "PharmacyOrder_registrationId_idx" ON "PharmacyOrder"("registrationId");

-- CreateIndex
CREATE UNIQUE INDEX "PharmacySiteOrder_backendOrderId_key" ON "PharmacySiteOrder"("backendOrderId");

-- CreateIndex
CREATE INDEX "PharmacySiteOrder_siteId_ownerSub_idx" ON "PharmacySiteOrder"("siteId", "ownerSub");

-- CreateIndex
CREATE INDEX "PharmacySiteOrder_open_updatedAt_idx" ON "PharmacySiteOrder"("open", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PharmacySiteOrder_siteId_requestKey_key" ON "PharmacySiteOrder"("siteId", "requestKey");

-- CreateIndex
CREATE INDEX "PharmacySiteQuote_siteId_actorKey_idx" ON "PharmacySiteQuote"("siteId", "actorKey");

-- CreateIndex
CREATE INDEX "PharmacySiteQuote_validUntil_idx" ON "PharmacySiteQuote"("validUntil");

-- CreateIndex
CREATE UNIQUE INDEX "PolicySetting_key_scope_scopeId_key" ON "PolicySetting"("key", "scope", "scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductRegistration_keyId_key" ON "ProductRegistration"("keyId");

-- CreateIndex
CREATE INDEX "ProfessionalCalendarEntry_practitionerId_blockedFrom_idx" ON "ProfessionalCalendarEntry"("practitionerId", "blockedFrom");

-- CreateIndex
CREATE INDEX "ProfessionalCalendarEntry_facilityId_blockedFrom_idx" ON "ProfessionalCalendarEntry"("facilityId", "blockedFrom");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalCalendarEntry_source_sourceRef_key" ON "ProfessionalCalendarEntry"("source", "sourceRef");

-- CreateIndex
CREATE INDEX "ProfessionalEarning_practitionerId_occurredAt_idx" ON "ProfessionalEarning"("practitionerId", "occurredAt");

-- CreateIndex
CREATE INDEX "ProfessionalEarning_orgRef_occurredAt_idx" ON "ProfessionalEarning"("orgRef", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalEarning_source_sourceRef_kind_key" ON "ProfessionalEarning"("source", "sourceRef", "kind");

-- CreateIndex
CREATE INDEX "ProfessionalExternalCalendar_practitionerId_idx" ON "ProfessionalExternalCalendar"("practitionerId");

-- CreateIndex
CREATE INDEX "ProfessionalFacilityHours_facilityId_idx" ON "ProfessionalFacilityHours"("facilityId");

-- CreateIndex
CREATE INDEX "ProfessionalLink_practitionerId_idx" ON "ProfessionalLink"("practitionerId");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalLink_product_orgRef_externalRef_key" ON "ProfessionalLink"("product", "orgRef", "externalRef");

-- CreateIndex
CREATE INDEX "ProfessionalNotice_practitionerId_createdAt_idx" ON "ProfessionalNotice"("practitionerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalNotice_source_sourceRef_key" ON "ProfessionalNotice"("source", "sourceRef");

-- CreateIndex
CREATE INDEX "ProfessionalWorkingHours_practitionerId_idx" ON "ProfessionalWorkingHours"("practitionerId");

-- CreateIndex
CREATE INDEX "Provider_status_nextSlotAt_idx" ON "Provider"("status", "nextSlotAt");

-- CreateIndex
CREATE INDEX "Provider_careType_status_idx" ON "Provider"("careType", "status");

-- CreateIndex
CREATE INDEX "Provider_status_specialty_idx" ON "Provider"("status", "specialty");

-- CreateIndex
CREATE INDEX "Provider_clinicId_clinicianId_idx" ON "Provider"("clinicId", "clinicianId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderApplicantAssist_codeHash_key" ON "ProviderApplicantAssist"("codeHash");

-- CreateIndex
CREATE INDEX "ProviderApplicantAssist_draftId_idx" ON "ProviderApplicantAssist"("draftId");

-- CreateIndex
CREATE INDEX "ProviderApplicantAssist_assistantSub_idx" ON "ProviderApplicantAssist"("assistantSub");

-- CreateIndex
CREATE INDEX "ProviderApplicantDocument_draftId_taskKey_idx" ON "ProviderApplicantDocument"("draftId", "taskKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderApplicantDraft_orgRef_key" ON "ProviderApplicantDraft"("orgRef");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderApplicantDraft_applicationId_key" ON "ProviderApplicantDraft"("applicationId");

-- CreateIndex
CREATE INDEX "ProviderApplicantDraft_sub_closedAt_idx" ON "ProviderApplicantDraft"("sub", "closedAt");

-- CreateIndex
CREATE INDEX "ProviderApplication_status_updatedAt_idx" ON "ProviderApplication"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "ProviderApplication_orgRef_idx" ON "ProviderApplication"("orgRef");

-- CreateIndex
CREATE INDEX "ProviderApplication_partnerConnectionId_idx" ON "ProviderApplication"("partnerConnectionId");

-- CreateIndex
CREATE INDEX "ProviderAudit_family_adapterId_createdAt_idx" ON "ProviderAudit"("family", "adapterId", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderAudit_tenantId_createdAt_idx" ON "ProviderAudit"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderBookingAttribution_siteId_createdAt_idx" ON "ProviderBookingAttribution"("siteId", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderDomainAudit_siteId_createdAt_idx" ON "ProviderDomainAudit"("siteId", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderDomainAudit_bindingId_createdAt_idx" ON "ProviderDomainAudit"("bindingId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderDomainBinding_hostKey_key" ON "ProviderDomainBinding"("hostKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderDomainBinding_primaryKey_key" ON "ProviderDomainBinding"("primaryKey");

-- CreateIndex
CREATE INDEX "ProviderDomainBinding_siteId_state_idx" ON "ProviderDomainBinding"("siteId", "state");

-- CreateIndex
CREATE INDEX "ProviderDomainBinding_host_idx" ON "ProviderDomainBinding"("host");

-- CreateIndex
CREATE INDEX "ProviderDomainBinding_state_nextRetryAt_idx" ON "ProviderDomainBinding"("state", "nextRetryAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderHealth_family_adapterId_environment_key" ON "ProviderHealth"("family", "adapterId", "environment");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderIdempotency_tenantId_family_adapterId_keyHash_key" ON "ProviderIdempotency"("tenantId", "family", "adapterId", "keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderModeOverride_family_environment_key" ON "ProviderModeOverride"("family", "environment");

-- CreateIndex
CREATE INDEX "ProviderOpsCase_queue_status_idx" ON "ProviderOpsCase"("queue", "status");

-- CreateIndex
CREATE INDEX "ProviderOpsCase_status_slaDueAt_idx" ON "ProviderOpsCase"("status", "slaDueAt");

-- CreateIndex
CREATE INDEX "ProviderOpsCase_assignee_status_idx" ON "ProviderOpsCase"("assignee", "status");

-- CreateIndex
CREATE INDEX "ProviderOpsCase_applicationId_idx" ON "ProviderOpsCase"("applicationId");

-- CreateIndex
CREATE INDEX "ProviderOpsCaseEvent_caseId_createdAt_idx" ON "ProviderOpsCaseEvent"("caseId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOtp_tenantId_refHash_key" ON "ProviderOtp"("tenantId", "refHash");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSite_slug_key" ON "ProviderSite"("slug");

-- CreateIndex
CREATE INDEX "ProviderSite_organizationId_market_idx" ON "ProviderSite"("organizationId", "market");

-- CreateIndex
CREATE INDEX "ProviderSiteEvent_siteId_createdAt_idx" ON "ProviderSiteEvent"("siteId", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderSiteHandoff_siteId_expiresAt_idx" ON "ProviderSiteHandoff"("siteId", "expiresAt");

-- CreateIndex
CREATE INDEX "ProviderSiteLaunchRun_siteId_startedAt_idx" ON "ProviderSiteLaunchRun"("siteId", "startedAt");

-- CreateIndex
CREATE INDEX "ProviderSiteRedirect_siteId_idx" ON "ProviderSiteRedirect"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSiteRevision_openKey_key" ON "ProviderSiteRevision"("openKey");

-- CreateIndex
CREATE INDEX "ProviderSiteRevision_siteId_state_idx" ON "ProviderSiteRevision"("siteId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSiteRevision_siteId_number_key" ON "ProviderSiteRevision"("siteId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSiteRevision_siteId_publishKey_key" ON "ProviderSiteRevision"("siteId", "publishKey");

-- CreateIndex
CREATE INDEX "ProviderSiteRoleGrant_sub_idx" ON "ProviderSiteRoleGrant"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSiteRoleGrant_siteId_sub_key" ON "ProviderSiteRoleGrant"("siteId", "sub");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSlotClaim_slotKey_key" ON "ProviderSlotClaim"("slotKey");

-- CreateIndex
CREATE INDEX "ProviderSlugQuarantine_siteId_idx" ON "ProviderSlugQuarantine"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSlugReservation_slugKey_key" ON "ProviderSlugReservation"("slugKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSlugReservation_purposeKey_key" ON "ProviderSlugReservation"("purposeKey");

-- CreateIndex
CREATE INDEX "ProviderSlugReservation_status_expiresAt_idx" ON "ProviderSlugReservation"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "ProviderSlugReservation_organizationId_createdAt_idx" ON "ProviderSlugReservation"("organizationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSlugReservation_siteId_idempotencyKey_key" ON "ProviderSlugReservation"("siteId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "ProviderSlugReview_status_createdAt_idx" ON "ProviderSlugReview"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderSuccessNudge_orgRef_createdAt_idx" ON "ProviderSuccessNudge"("orgRef", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderSuccessNudge_signalId_idx" ON "ProviderSuccessNudge"("signalId");

-- CreateIndex
CREATE INDEX "ProviderSuccessSignal_resolvedAt_signal_idx" ON "ProviderSuccessSignal"("resolvedAt", "signal");

-- CreateIndex
CREATE INDEX "ProviderSuccessSignal_orgRef_resolvedAt_idx" ON "ProviderSuccessSignal"("orgRef", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSuccessSignal_orgRef_signal_sourceRef_firstSeenAt_key" ON "ProviderSuccessSignal"("orgRef", "signal", "sourceRef", "firstSeenAt");

-- CreateIndex
CREATE INDEX "ProviderVerificationCheck_applicationId_kind_idx" ON "ProviderVerificationCheck"("applicationId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderWebhookReceipt_family_adapterId_eventHash_key" ON "ProviderWebhookReceipt"("family", "adapterId", "eventHash");

-- CreateIndex
CREATE UNIQUE INDEX "ProvisioningRun_idempotencyKey_key" ON "ProvisioningRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ProvisioningRun_applicationId_idx" ON "ProvisioningRun"("applicationId");

-- CreateIndex
CREATE INDEX "ProvisioningRun_status_updatedAt_idx" ON "ProvisioningRun"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "ProvisioningStep_runId_ord_idx" ON "ProvisioningStep"("runId", "ord");

-- CreateIndex
CREATE UNIQUE INDEX "ProvisioningStep_runId_key_key" ON "ProvisioningStep"("runId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "PspSettlementFile_psp_sha256_key" ON "PspSettlementFile"("psp", "sha256");

-- CreateIndex
CREATE INDEX "PspSettlementLine_fileId_idx" ON "PspSettlementLine"("fileId");

-- CreateIndex
CREATE UNIQUE INDEX "PspSettlementLine_psp_pspRef_kind_key" ON "PspSettlementLine"("psp", "pspRef", "kind");

-- CreateIndex
CREATE INDEX "RaAgreement_payerPartyRef_status_idx" ON "RaAgreement"("payerPartyRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RaAgreement_agreementKey_version_key" ON "RaAgreement"("agreementKey", "version");

-- CreateIndex
CREATE INDEX "RaDispute_caseId_state_idx" ON "RaDispute"("caseId", "state");

-- CreateIndex
CREATE INDEX "RaDispute_raisedByOrgRef_idx" ON "RaDispute"("raisedByOrgRef");

-- CreateIndex
CREATE INDEX "RadiologySiteCentre_organizationId_idx" ON "RadiologySiteCentre"("organizationId");

-- CreateIndex
CREATE INDEX "RadiologySiteRecord_kind_scope_status_idx" ON "RadiologySiteRecord"("kind", "scope", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RadiologySiteRecord_kind_scope_key_key" ON "RadiologySiteRecord"("kind", "scope", "key");

-- CreateIndex
CREATE INDEX "RateLimitBucket_expiresAt_idx" ON "RateLimitBucket"("expiresAt");

-- CreateIndex
CREATE INDEX "RecordAccessEvent_ownerSub_person_at_idx" ON "RecordAccessEvent"("ownerSub", "person", "at");

-- CreateIndex
CREATE INDEX "RecordAccessEvent_actorSub_at_idx" ON "RecordAccessEvent"("actorSub", "at");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_idempotencyKey_key" ON "Refund"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "RefundDestinationChoice_refundId_key" ON "RefundDestinationChoice"("refundId");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_sub_idx" ON "RefundDestinationChoice"("sub");

-- CreateIndex
CREATE INDEX "RefundDestinationChoice_bookingId_idx" ON "RefundDestinationChoice"("bookingId");

-- CreateIndex
CREATE INDEX "RegistryAffiliation_practitionerId_facilityId_idx" ON "RegistryAffiliation"("practitionerId", "facilityId");

-- CreateIndex
CREATE INDEX "RegistryBranch_organizationId_idx" ON "RegistryBranch"("organizationId");

-- CreateIndex
CREATE INDEX "RegistryBranch_facilityId_idx" ON "RegistryBranch"("facilityId");

-- CreateIndex
CREATE UNIQUE INDEX "RegistryFacility_market_licenceAuthority_licenceNumber_key" ON "RegistryFacility"("market", "licenceAuthority", "licenceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "RegistryPractitioner_accountSub_key" ON "RegistryPractitioner"("accountSub");

-- CreateIndex
CREATE UNIQUE INDEX "RegistryPractitioner_market_licenceAuthority_licenceNumber_key" ON "RegistryPractitioner"("market", "licenceAuthority", "licenceNumber");

-- CreateIndex
CREATE INDEX "RegistryPrivilege_affiliationId_procedureId_idx" ON "RegistryPrivilege"("affiliationId", "procedureId");

-- CreateIndex
CREATE UNIQUE INDEX "ReliabilityBadgeGrant_sub_providerKey_key" ON "ReliabilityBadgeGrant"("sub", "providerKey");

-- CreateIndex
CREATE INDEX "ReliabilityDispute_status_createdAt_idx" ON "ReliabilityDispute"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ReliabilityDispute_factId_idx" ON "ReliabilityDispute"("factId");

-- CreateIndex
CREATE INDEX "ReliabilityDispute_sub_idx" ON "ReliabilityDispute"("sub");

-- CreateIndex
CREATE INDEX "ReliabilityFact_sub_occurredAt_idx" ON "ReliabilityFact"("sub", "occurredAt");

-- CreateIndex
CREATE INDEX "ReliabilityFact_providerKey_sub_idx" ON "ReliabilityFact"("providerKey", "sub");

-- CreateIndex
CREATE INDEX "ReliabilityFact_expiresAt_idx" ON "ReliabilityFact"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReliabilityFact_sourceType_sourceRef_kind_key" ON "ReliabilityFact"("sourceType", "sourceRef", "kind");

-- CreateIndex
CREATE INDEX "ReplicaRecord_model_updatedAt_idx" ON "ReplicaRecord"("model", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Review_bookingId_key" ON "Review"("bookingId");

-- CreateIndex
CREATE INDEX "Review_providerId_status_idx" ON "Review"("providerId", "status");

-- CreateIndex
CREATE INDEX "Review_providerType_providerId_status_idx" ON "Review"("providerType", "providerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RewardLedgerEntry_idempotencyKey_key" ON "RewardLedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "RewardLedgerEntry_lotId_createdAt_idx" ON "RewardLedgerEntry"("lotId", "createdAt");

-- CreateIndex
CREATE INDEX "RewardLedgerEntry_bookingId_idx" ON "RewardLedgerEntry"("bookingId");

-- CreateIndex
CREATE INDEX "RewardLedgerEntry_refundId_idx" ON "RewardLedgerEntry"("refundId");

-- CreateIndex
CREATE INDEX "RewardLot_sub_status_idx" ON "RewardLot"("sub", "status");

-- CreateIndex
CREATE INDEX "RewardLot_expiresAt_status_idx" ON "RewardLot"("expiresAt", "status");

-- CreateIndex
CREATE INDEX "RewardLot_relationshipId_idx" ON "RewardLot"("relationshipId");

-- CreateIndex
CREATE INDEX "RewardLot_campaignId_idx" ON "RewardLot"("campaignId");

-- CreateIndex
CREATE INDEX "RewardLot_ownerSub_idx" ON "RewardLot"("ownerSub");

-- CreateIndex
CREATE INDEX "RewardLot_householdId_idx" ON "RewardLot"("householdId");

-- CreateIndex
CREATE UNIQUE INDEX "SafetyAlert_alertId_key" ON "SafetyAlert"("alertId");

-- CreateIndex
CREATE INDEX "SafetyAlert_status_raisedAt_idx" ON "SafetyAlert"("status", "raisedAt");

-- CreateIndex
CREATE INDEX "SafetyAlert_bookingId_idx" ON "SafetyAlert"("bookingId");

-- CreateIndex
CREATE INDEX "SafetyAlertAction_alertId_createdAt_idx" ON "SafetyAlertAction"("alertId", "createdAt");

-- CreateIndex
CREATE INDEX "SeoQualityReport_templateKind_score_idx" ON "SeoQualityReport"("templateKind", "score");

-- CreateIndex
CREATE UNIQUE INDEX "SeoQualityReport_page_hash_key" ON "SeoQualityReport"("market", "pageKey", "locale", "contentHash");

-- CreateIndex
CREATE INDEX "SeoSettingVersion_surface_section_status_idx" ON "SeoSettingVersion"("surface", "section", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SeoSettingVersion_surface_section_version_key" ON "SeoSettingVersion"("surface", "section", "version");

-- CreateIndex
CREATE INDEX "SharedRecord_sub_status_createdAt_idx" ON "SharedRecord"("sub", "status", "createdAt");

-- CreateIndex
CREATE INDEX "SharedRecord_kiorlyPatientId_idx" ON "SharedRecord"("kiorlyPatientId");

-- CreateIndex
CREATE UNIQUE INDEX "SharedRecord_sub_kind_sourceRef_key" ON "SharedRecord"("sub", "kind", "sourceRef");

-- CreateIndex
CREATE INDEX "SponsoredPromotionProjection_orgRef_status_idx" ON "SponsoredPromotionProjection"("orgRef", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SponsoredPromotionProjection_promotionId_version_key" ON "SponsoredPromotionProjection"("promotionId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionCreditLedgerEntry_idempotencyKey_key" ON "SubscriptionCreditLedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SubscriptionCreditLedgerEntry_subscriptionId_createdAt_idx" ON "SubscriptionCreditLedgerEntry"("subscriptionId", "createdAt");

-- CreateIndex
CREATE INDEX "SubscriptionCreditLedgerEntry_createdAt_idx" ON "SubscriptionCreditLedgerEntry"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionCreditLedgerEntry_period_key" ON "SubscriptionCreditLedgerEntry"("subscriptionId", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "SurgicalActorScope_kind_ref_idx" ON "SurgicalActorScope"("kind", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalActorScope_sub_kind_ref_key" ON "SurgicalActorScope"("sub", "kind", "ref");

-- CreateIndex
CREATE INDEX "SurgicalCase_market_journeyStatus_idx" ON "SurgicalCase"("market", "journeyStatus");

-- CreateIndex
CREATE INDEX "SurgicalCase_coordinatorRef_idx" ON "SurgicalCase"("coordinatorRef");

-- CreateIndex
CREATE INDEX "SurgicalCase_patientSub_idx" ON "SurgicalCase"("patientSub");

-- CreateIndex
CREATE INDEX "SurgicalCase_orgRef_idx" ON "SurgicalCase"("orgRef");

-- CreateIndex
CREATE INDEX "SurgicalCase_facilityRef_idx" ON "SurgicalCase"("facilityRef");

-- CreateIndex
CREATE INDEX "SurgicalCase_secondOpinionOfCaseId_idx" ON "SurgicalCase"("secondOpinionOfCaseId");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalProcedure_procedureId_key" ON "SurgicalProcedure"("procedureId");

-- CreateIndex
CREATE INDEX "SurgicalProcedure_specialty_publicationStatus_idx" ON "SurgicalProcedure"("specialty", "publicationStatus");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalQuotation_quotationId_key" ON "SurgicalQuotation"("quotationId");

-- CreateIndex
CREATE INDEX "SurgicalQuotation_caseId_status_idx" ON "SurgicalQuotation"("caseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SurgicalQuotation_caseId_revision_key" ON "SurgicalQuotation"("caseId", "revision");

-- CreateIndex
CREATE INDEX "SurveyResponse_deliveredAt_attempts_idx" ON "SurveyResponse"("deliveredAt", "attempts");

-- CreateIndex
CREATE UNIQUE INDEX "SurveyResponse_clientKey_orgRef_surveyRef_key" ON "SurveyResponse"("clientKey", "orgRef", "surveyRef");

-- CreateIndex
CREATE UNIQUE INDEX "TeleSession_bookingId_key" ON "TeleSession"("bookingId");

-- CreateIndex
CREATE INDEX "TeleSession_sub_status_idx" ON "TeleSession"("sub", "status");

-- CreateIndex
CREATE INDEX "TravelAgency_status_market_idx" ON "TravelAgency"("status", "market");

-- CreateIndex
CREATE UNIQUE INDEX "TravelAgency_market_licenceAuthority_licenceNumber_key" ON "TravelAgency"("market", "licenceAuthority", "licenceNumber");

-- CreateIndex
CREATE INDEX "TravelAgencyMember_sub_idx" ON "TravelAgencyMember"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "TravelAgencyMember_agencyId_sub_key" ON "TravelAgencyMember"("agencyId", "sub");

-- CreateIndex
CREATE INDEX "TravelAgreement_agencyId_status_idx" ON "TravelAgreement"("agencyId", "status");

-- CreateIndex
CREATE INDEX "TravelAgreement_counterpartyKind_counterpartyId_status_idx" ON "TravelAgreement"("counterpartyKind", "counterpartyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TravelAgreement_agreementRef_version_key" ON "TravelAgreement"("agreementRef", "version");

-- CreateIndex
CREATE INDEX "TravelSupplierContract_agencyId_status_idx" ON "TravelSupplierContract"("agencyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TravelSupplierContract_supplierId_version_key" ON "TravelSupplierContract"("supplierId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "VerticalBooking_holdRef_key" ON "VerticalBooking"("holdRef");

-- CreateIndex
CREATE INDEX "VerticalBooking_sub_status_idx" ON "VerticalBooking"("sub", "status");

-- CreateIndex
CREATE INDEX "VerticalBooking_product_orgRef_idx" ON "VerticalBooking"("product", "orgRef");

-- CreateIndex
CREATE INDEX "VerticalFormReceipt_sub_product_orgRef_idx" ON "VerticalFormReceipt"("sub", "product", "orgRef");

-- CreateIndex
CREATE UNIQUE INDEX "VerticalFormReceipt_product_orgRef_submissionId_key" ON "VerticalFormReceipt"("product", "orgRef", "submissionId");

-- CreateIndex
CREATE INDEX "VerticalPlanAcceptance_sub_idx" ON "VerticalPlanAcceptance"("sub");

-- CreateIndex
CREATE UNIQUE INDEX "VerticalPlanAcceptance_product_orgRef_planRef_planVersion_s_key" ON "VerticalPlanAcceptance"("product", "orgRef", "planRef", "planVersion", "sub");

-- CreateIndex
CREATE INDEX "WaitlistEntry_replacesBookingId_idx" ON "WaitlistEntry"("replacesBookingId");

-- CreateIndex
CREATE INDEX "WaitlistEntry_providerId_status_idx" ON "WaitlistEntry"("providerId", "status");

-- CreateIndex
CREATE INDEX "WaitlistEntry_sub_status_idx" ON "WaitlistEntry"("sub", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WaitlistOffer_clinicOfferId_key" ON "WaitlistOffer"("clinicOfferId");

-- CreateIndex
CREATE INDEX "WaitlistOffer_status_expiresAt_idx" ON "WaitlistOffer"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "WaitlistOffer_entryId_startsAt_key" ON "WaitlistOffer"("entryId", "startsAt");

-- CreateIndex
CREATE INDEX "WhatsappContactWindow_lastInboundAt_idx" ON "WhatsappContactWindow"("lastInboundAt");

-- CreateIndex
CREATE INDEX "WhatsappTemplate_key_language_idx" ON "WhatsappTemplate"("key", "language");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappTemplate_metaName_language_key" ON "WhatsappTemplate"("metaName", "language");

-- CreateIndex
CREATE UNIQUE INDEX "WidgetRegistration_orgRef_key" ON "WidgetRegistration"("orgRef");

-- CreateIndex
CREATE INDEX "WidgetRegistration_orgSlug_idx" ON "WidgetRegistration"("orgSlug");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowOpsTask_idempotencyKey_key" ON "WorkflowOpsTask"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WorkflowOpsTask_tenantId_createdAt_idx" ON "WorkflowOpsTask"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkforceIdentity_accountSub_key" ON "WorkforceIdentity"("accountSub");

-- AddForeignKey
ALTER TABLE "BookingEvent" ADD CONSTRAINT "BookingEvent_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "BookingIntent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsContentVersion" ADD CONSTRAINT "CmsContentVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsPublishRun" ADD CONSTRAINT "CmsPublishRun_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsPublishStaging" ADD CONSTRAINT "CmsPublishStaging_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CmsContentDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationAttempt" ADD CONSTRAINT "CommunicationAttempt_communicationId_fkey" FOREIGN KEY ("communicationId") REFERENCES "Communication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorporateLeadHistory" ADD CONSTRAINT "CorporateLeadHistory_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "CorporateLead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthAttributionDecision" ADD CONSTRAINT "GrowthAttributionDecision_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "GrowthConfigVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignApproval" ADD CONSTRAINT "GrowthCampaignApproval_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignBudgetDaily" ADD CONSTRAINT "GrowthCampaignBudgetDaily_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignCreative" ADD CONSTRAINT "GrowthCampaignCreative_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthCampaignStatusHistory" ADD CONSTRAINT "GrowthCampaignStatusHistory_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowthProviderProspectHistory" ADD CONSTRAINT "GrowthProviderProspectHistory_prospectId_fkey" FOREIGN KEY ("prospectId") REFERENCES "GrowthProviderProspect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportCommitItem" ADD CONSTRAINT "ImportCommitItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportDecision" ADD CONSTRAINT "ImportDecision_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportFile" ADD CONSTRAINT "ImportFile_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportTask" ADD CONSTRAINT "ImportTask_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadEnrolmentReveal" ADD CONSTRAINT "LeadEnrolmentReveal_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "LeadOnboardingRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadEvent" ADD CONSTRAINT "LeadEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadOnboardingRequest" ADD CONSTRAINT "LeadOnboardingRequest_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_txId_fkey" FOREIGN KEY ("txId") REFERENCES "LedgerTx"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnershipCode" ADD CONSTRAINT "PartnershipCode_programId_fkey" FOREIGN KEY ("programId") REFERENCES "PartnershipProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnershipCodeRedemption" ADD CONSTRAINT "PartnershipCodeRedemption_programId_fkey" FOREIGN KEY ("programId") REFERENCES "PartnershipProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnershipProgram" ADD CONSTRAINT "PartnershipProgram_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GrowthCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentDispute" ADD CONSTRAINT "PaymentDispute_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RewardLedgerEntry" ADD CONSTRAINT "RewardLedgerEntry_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "RewardLot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SafetyAlertAction" ADD CONSTRAINT "SafetyAlertAction_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "SafetyAlert"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistOffer" ADD CONSTRAINT "WaitlistOffer_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "WaitlistEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

