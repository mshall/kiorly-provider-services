-- AH-C2 F1 (W540): the Pay ledger has ONE owner. While the Provider runs on its OWN database the money state (payment intents, ledger, refunds, payouts) must not be created here,
-- or it splits from the Pay owner database that Marketplace, Control Center and reconciliation read. Additive: one function and row triggers, no table or column touched, no data rewritten.
-- Behaviour: a write to a guarded table raises PAY_LEDGER_NOT_OWNED_HERE when the session setting kiorly.pay_ledger_guard is 'deny'. Unset or any other value = allowed (today's behaviour, so
-- every existing database and test run is unchanged). `provider-migrate --apply` on an EMPTY own database sets the database default to 'deny'; routing Pay to the owner lifts it.
-- Not guarded on purpose: WebhookReceipt (the dedupe ledger of Clinic booking webhooks, not money state: guarding it broke booking webhooks in the rehearsal) and operator configuration tables.
-- Rollback (no deploy, no data change): ALTER DATABASE <db> RESET kiorly.pay_ledger_guard;   (full removal: drop the triggers pay_ledger_guard_* and the function kiorly_pay_ledger_write_guard)
CREATE OR REPLACE FUNCTION kiorly_pay_ledger_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('kiorly.pay_ledger_guard', true) = 'deny' THEN
    RAISE EXCEPTION 'PAY_LEDGER_NOT_OWNED_HERE: % on % refused, the Pay ledger is not owned by this database', TG_OP, TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER pay_ledger_guard_paymentintent BEFORE INSERT OR UPDATE OR DELETE ON "PaymentIntent" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_paymentattempt BEFORE INSERT OR UPDATE OR DELETE ON "PaymentAttempt" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_paymentdispute BEFORE INSERT OR UPDATE OR DELETE ON "PaymentDispute" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_paymentmethodtoken BEFORE INSERT OR UPDATE OR DELETE ON "PaymentMethodToken" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_refund BEFORE INSERT OR UPDATE OR DELETE ON "Refund" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_payout BEFORE INSERT OR UPDATE OR DELETE ON "Payout" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_ledgertx BEFORE INSERT OR UPDATE OR DELETE ON "LedgerTx" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_ledgerentry BEFORE INSERT OR UPDATE OR DELETE ON "LedgerEntry" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_paylink BEFORE INSERT OR UPDATE OR DELETE ON "PayLink" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_paylinkissue BEFORE INSERT OR UPDATE OR DELETE ON "PayLinkIssue" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_payroutingdecision BEFORE INSERT OR UPDATE OR DELETE ON "PayRoutingDecision" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_paywebhookinbox BEFORE INSERT OR UPDATE OR DELETE ON "PayWebhookInbox" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_pspsettlementfile BEFORE INSERT OR UPDATE OR DELETE ON "PspSettlementFile" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
CREATE TRIGGER pay_ledger_guard_pspsettlementline BEFORE INSERT OR UPDATE OR DELETE ON "PspSettlementLine" FOR EACH ROW EXECUTE FUNCTION kiorly_pay_ledger_write_guard();
