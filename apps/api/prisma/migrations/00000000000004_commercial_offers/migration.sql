-- ADR-212 rule 2 (D-G), additive: commercial offers, decisions, admin exceptions, idempotency store.

CREATE TABLE "CommercialOffer" (
    "id" TEXT NOT NULL,
    "contractRef" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PRICE_CHANGE',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "counterpartySub" TEXT NOT NULL,
    "terms" JSONB NOT NULL,
    "termsHash" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "renewalDate" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "supersedesId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentBy" TEXT,
    "sentAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closeReason" TEXT,

    CONSTRAINT "CommercialOffer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommercialOfferDecision" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "sessionHash" TEXT,
    "termsHash" TEXT NOT NULL,
    "evidenceHash" TEXT NOT NULL,
    "exceptionId" TEXT,
    "note" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommercialOfferDecision_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommercialOfferException" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'ADMIN_ACCEPT',
    "requestedBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "secondApprover" TEXT,
    "approvedAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "CommercialOfferException_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommercialOfferIdempotency" (
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommercialOfferIdempotency_pkey" PRIMARY KEY ("scope","key")
);

CREATE UNIQUE INDEX "CommercialOffer_contractRef_version_key" ON "CommercialOffer"("contractRef", "version");
CREATE INDEX "CommercialOffer_counterpartySub_status_idx" ON "CommercialOffer"("counterpartySub", "status");
CREATE UNIQUE INDEX "CommercialOfferDecision_offerId_key" ON "CommercialOfferDecision"("offerId");
CREATE INDEX "CommercialOfferException_offerId_idx" ON "CommercialOfferException"("offerId");

-- Second line of defence (the service is the first): at most ONE open (SENT) offer per contract.
CREATE UNIQUE INDEX "CommercialOffer_one_sent_per_contract" ON "CommercialOffer"("contractRef") WHERE "status" = 'SENT';

ALTER TABLE "CommercialOffer" ADD CONSTRAINT "CommercialOffer_status_check" CHECK ("status" IN ('DRAFT','SENT','ACCEPTED','REJECTED','EXPIRED','WITHDRAWN'));
ALTER TABLE "CommercialOffer" ADD CONSTRAINT "CommercialOffer_kind_check" CHECK ("kind" IN ('PRICE_CHANGE','TERMS_CHANGE','BASELINE'));
ALTER TABLE "CommercialOffer" ADD CONSTRAINT "CommercialOffer_version_check" CHECK ("version" >= 1);
-- Never retroactive: a sent offer takes effect at or after the moment it was sent (a baseline records the existing terms and is exempt; a draft withdrawn before it was ever sent has no sentAt and was never in force).
ALTER TABLE "CommercialOffer" ADD CONSTRAINT "CommercialOffer_not_retroactive" CHECK ("kind" = 'BASELINE' OR "status" = 'DRAFT' OR ("status" = 'WITHDRAWN' AND "sentAt" IS NULL) OR ("sentAt" IS NOT NULL AND "effectiveFrom" >= "sentAt"));
ALTER TABLE "CommercialOffer" ADD CONSTRAINT "CommercialOffer_sent_has_expiry" CHECK ("kind" = 'BASELINE' OR "status" = 'DRAFT' OR "status" = 'WITHDRAWN' OR "expiresAt" IS NOT NULL);
ALTER TABLE "CommercialOfferDecision" ADD CONSTRAINT "CommercialOfferDecision_decision_check" CHECK ("decision" IN ('ACCEPT','REJECT'));
ALTER TABLE "CommercialOfferDecision" ADD CONSTRAINT "CommercialOfferDecision_channel_check" CHECK ("channel" IN ('PORTAL','SIGNED_API','ADMIN_EXCEPTION','BASELINE_BACKFILL'));
ALTER TABLE "CommercialOfferDecision" ADD CONSTRAINT "CommercialOfferDecision_exception_channel" CHECK (("channel" = 'ADMIN_EXCEPTION') = ("exceptionId" IS NOT NULL));
ALTER TABLE "CommercialOfferException" ADD CONSTRAINT "CommercialOfferException_distinct_people" CHECK ("secondApprover" IS NULL OR "secondApprover" <> "requestedBy");
ALTER TABLE "CommercialOfferException" ADD CONSTRAINT "CommercialOfferException_reason_len" CHECK (char_length("reason") >= 20 AND char_length("evidenceRef") >= 3);
ALTER TABLE "CommercialOfferDecision" ADD CONSTRAINT "CommercialOfferDecision_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "CommercialOffer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CommercialOfferException" ADD CONSTRAINT "CommercialOfferException_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "CommercialOffer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Offer guard: no delete; a decided offer never changes; the commercial content is immutable; only the lawful transitions; a decision is the ONLY way to ACCEPTED or REJECTED.
CREATE OR REPLACE FUNCTION public.commercial_offer_guard() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'CommercialOffer is history: it is never deleted'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind <> 'BASELINE' AND NEW.status <> 'DRAFT' THEN RAISE EXCEPTION 'CommercialOffer: a new offer starts as DRAFT'; END IF;
    IF NEW.kind = 'BASELINE' AND NOT (NEW.status = 'ACCEPTED' AND NEW.version = 1) THEN RAISE EXCEPTION 'CommercialOffer: a baseline is accepted version 1'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('ACCEPTED','REJECTED','EXPIRED','WITHDRAWN') THEN RAISE EXCEPTION 'CommercialOffer is append-only: a closed offer never changes'; END IF;
  IF NEW.id <> OLD.id OR NEW."contractRef" <> OLD."contractRef" OR NEW.version <> OLD.version OR NEW.kind <> OLD.kind OR NEW."counterpartySub" <> OLD."counterpartySub"
     OR NEW.terms::text <> OLD.terms::text OR NEW."termsHash" <> OLD."termsHash" OR NEW."effectiveFrom" <> OLD."effectiveFrom" OR NEW."renewalDate" IS DISTINCT FROM OLD."renewalDate"
     OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" OR NEW."supersedesId" IS DISTINCT FROM OLD."supersedesId" OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'CommercialOffer: the content of an offer is immutable (create a new version)';
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF NOT ((OLD.status = 'DRAFT' AND NEW.status IN ('SENT','WITHDRAWN')) OR (OLD.status = 'SENT' AND NEW.status IN ('ACCEPTED','REJECTED','EXPIRED','WITHDRAWN'))) THEN
    RAISE EXCEPTION 'CommercialOffer: transition % to % is not allowed', OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'ACCEPTED' AND NOT EXISTS (SELECT 1 FROM "CommercialOfferDecision" d WHERE d."offerId" = NEW.id AND d.decision = 'ACCEPT') THEN RAISE EXCEPTION 'CommercialOffer: ACCEPTED needs a recorded ACCEPT decision'; END IF;
  IF NEW.status = 'REJECTED' AND NOT EXISTS (SELECT 1 FROM "CommercialOfferDecision" d WHERE d."offerId" = NEW.id AND d.decision = 'REJECT') THEN RAISE EXCEPTION 'CommercialOffer: REJECTED needs a recorded REJECT decision'; END IF;
  RETURN NEW;
END; $function$;
CREATE TRIGGER commercial_offer_guard BEFORE INSERT OR UPDATE OR DELETE ON "CommercialOffer" FOR EACH ROW EXECUTE FUNCTION commercial_offer_guard();

-- Decision guard: append-only; only on a SENT offer that has not expired, by the named counterparty (or an admin exception); the terms hash must be the offer's.
CREATE OR REPLACE FUNCTION public.commercial_offer_decision_guard() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE o "CommercialOffer"%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'CommercialOfferDecision is append-only'; END IF;
  SELECT * INTO o FROM "CommercialOffer" WHERE id = NEW."offerId" FOR UPDATE;
  IF o.id IS NULL THEN RAISE EXCEPTION 'CommercialOfferDecision: unknown offer'; END IF;
  IF NEW.channel = 'BASELINE_BACKFILL' THEN
    IF o.kind <> 'BASELINE' THEN RAISE EXCEPTION 'CommercialOfferDecision: only a baseline is backfilled'; END IF;
    RETURN NEW;
  END IF;
  IF o.status <> 'SENT' THEN RAISE EXCEPTION 'CommercialOfferDecision: only a SENT offer can be decided (is %)', o.status; END IF;
  IF o."expiresAt" IS NOT NULL AND o."expiresAt" <= NEW."decidedAt" THEN RAISE EXCEPTION 'CommercialOfferDecision: the offer has expired'; END IF;
  IF NEW."termsHash" <> o."termsHash" THEN RAISE EXCEPTION 'CommercialOfferDecision: the decision is not about these terms'; END IF;
  IF NEW.channel <> 'ADMIN_EXCEPTION' AND NEW."decidedBy" <> o."counterpartySub" THEN RAISE EXCEPTION 'CommercialOfferDecision: only the provider counterparty decides'; END IF;
  IF NEW.channel = 'ADMIN_EXCEPTION' AND NOT EXISTS (SELECT 1 FROM "CommercialOfferException" e WHERE e.id = NEW."exceptionId" AND e."offerId" = o.id AND e."secondApprover" IS NOT NULL AND e."usedAt" IS NOT NULL AND e."expiresAt" > NEW."decidedAt" AND e."requestedBy" = NEW."decidedBy") THEN
    RAISE EXCEPTION 'CommercialOfferDecision: an admin decision needs an approved, unexpired, used exception';
  END IF;
  RETURN NEW;
END; $function$;
CREATE TRIGGER commercial_offer_decision_guard BEFORE INSERT OR UPDATE OR DELETE ON "CommercialOfferDecision" FOR EACH ROW EXECUTE FUNCTION commercial_offer_decision_guard();

-- Exception guard: no delete; the facts never change; approval (once, by someone else) and use (once, after approval) are the only updates.
CREATE OR REPLACE FUNCTION public.commercial_offer_exception_guard() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'CommercialOfferException is history: it is never deleted'; END IF;
  IF NEW.id <> OLD.id OR NEW."offerId" <> OLD."offerId" OR NEW.kind <> OLD.kind OR NEW."requestedBy" <> OLD."requestedBy" OR NEW.reason <> OLD.reason OR NEW."evidenceRef" <> OLD."evidenceRef" OR NEW."expiresAt" <> OLD."expiresAt" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'CommercialOfferException: the facts of an exception never change';
  END IF;
  IF OLD."secondApprover" IS NOT NULL AND (NEW."secondApprover" IS DISTINCT FROM OLD."secondApprover" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt") THEN RAISE EXCEPTION 'CommercialOfferException: an approval never changes'; END IF;
  IF OLD."usedAt" IS NOT NULL AND NEW."usedAt" IS DISTINCT FROM OLD."usedAt" THEN RAISE EXCEPTION 'CommercialOfferException: used once'; END IF;
  IF NEW."usedAt" IS NOT NULL AND NEW."secondApprover" IS NULL THEN RAISE EXCEPTION 'CommercialOfferException: not approved yet'; END IF;
  RETURN NEW;
END; $function$;
CREATE TRIGGER commercial_offer_exception_guard BEFORE UPDATE OR DELETE ON "CommercialOfferException" FOR EACH ROW EXECUTE FUNCTION commercial_offer_exception_guard();
