/**
 * Diagnostics: comparison across labs, electronic lab orders, Pay (synthetic data only), provider half. The Pay cases run in lab-booking-pay.int.spec.ts (same names). The comparison and the electronic lab
 * order cases drive the marketplace diagnostics module (no /diagnostics or lab-order route is in the provider OpenAPI) and stay in the marketplace two-service suite unchanged; each is a named TODO here
 * (owner: marketplace two-service suite, aa724) so the old and new case lists stay equal.
 */
describe('Diagnostics: comparison across labs, electronic lab orders (provider half: marketplace-served)', () => {
  describe('compare', () => {
    it.todo("default OFF; then complete coverage first, partial labs listed with what is missing, accreditation NOT VERIFIED without a record, rating stub honest");
    it.todo("home collection filters labs and adds the lab's own quoted fee to the total cost");
    it.todo("accreditation appears ONLY from a VERIFIED unexpired facility record fed by the Lab; expiry, revocation and a non-lab caller are refused");
    it.todo("NEVER ranked by commission: the same request with a 0 % and a 90 % take rate and a per-lab override answers the same order");
  });
  describe('lab orders', () => {
    it.todo("default OFF; the issuer gate is fail closed: product, prescriber verification, booking, provider");
    it.todo("issue -> idempotent -> patient sees it (no clinical info leaked in the notification) -> amend supersedes -> digest and consent token are stable and keyed");
    it.todo("the patient books EXACTLY the ordered tests once; the order is fulfilled when results are released, freed when the booking dies; compare can start from the order");
    it.todo("cancel by the issuer; fulfilled orders cannot be cancelled; expired orders cannot be booked");
    it.todo("external doctor intake: partner HMAC + the patient's 24 h code, flag OFF by default, same verified-licence gate, consent needed, cancel only by its own partner (FHIR ServiceRequest is a documented mapping only)");
  });
});
