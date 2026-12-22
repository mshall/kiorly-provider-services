/**
 * Patient feedback engine (contracts 1.64.0, kiorly.patient_feedback), provider half: there is none. Reviews, moderation, the signed provider reply API, invitation links and the rating lexicon
 * are marketplace-served (no /feedback route is in the provider OpenAPI), so every case stays in the marketplace two-service suite unchanged. Each is listed here as a named TODO
 * (owner: marketplace two-service suite, aa724) so the old and new case lists stay equal.
 */
describe('patient feedback engine (contracts 1.64.0) (provider half: marketplace-served)', () => {
  it.todo('a completed Kiorly visit: doctor dimensions, tags, personal data stripped, first name and initial only, one review per visit with an edit window');
  it.todo('offensive comments (EN, AR, Arabizi) wait for moderation; stars count per setting; ops approve, hide or edit-mask with a reason (audited)');
  it.todo('a product invitation link opens the one review form without a login, lands on the provider profile and still answers the product survey (asked once)');
  it.todo('contracts 1.68.0: a link without orgName shows the listing named by providerRef (else the registration name)');
  it.todo('providers read and reply over the signed API (once, editable, filtered); other organisations see nothing');
  it.todo('a partner signing links with its own organisation id (not the registration id) still sees and answers its reviews');
  it.todo('pharmacy orders: only a dispensed order of this patient; report abuse sends a review back to moderation at the threshold');
  it.todo('questions and the lexicon are configuration: marketing edits a type (AR/EN), ops add a term; invalid edits are refused');
});
