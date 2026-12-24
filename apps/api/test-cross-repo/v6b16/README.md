# V6 B16: Clinic to Lab through Passport (cross-repository qualification)

`clinic-to-lab.xspec.ts` starts the real Kiorly Clinic API and the real Kiorly Lab API as child processes, runs this service (Passport) in the test process, and
drives a lab order forward and its result back over the signed HTTP routes. Each application has its own Postgres database. Synthetic data only.

It is **not** part of `npm test` or CI: it needs the two sibling repositories. Evidence from it is local (FIXTURE_TESTED). The part that guards this repository in CI
is `test/v6b16-lab-consent-revoked.int.spec.ts`.

Doubles: the marketplace-owned services of Passport (records vault, availability, access reads), the payment provider (fake checkout), the patient link row (created
directly, no identity-linking journey), the Lab facility verification (none recorded) and the launch-locked flags (gate fixtures inside the throwaway database).

## Run
1. Clinic checkout: `npm ci`, then `DATABASE_URL=<any> npm run build -w apps/api`.
2. Lab checkout: `npm ci`, then `DATABASE_URL=<any> npm run build -w apps/api` (generates the Prisma client).
3. This checkout: `npm run setup`.
4. With a throwaway Postgres and ports 47611 and 47612 free (override: `B16_PASSPORT_PORT`, `B16_CLINIC_PORT`):

```sh
B16_PG=postgresql://postgres:postgres@127.0.0.1:55616 \
B16_CLINIC_API=<clinic>/apps/api B16_LAB_API=<lab>/apps/api \
apps/api/test-cross-repo/v6b16/run.sh
```
