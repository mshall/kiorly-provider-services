# G02 provider independence: clean build, independent deploy, rollback (runbook and evidence plan)

Evidence labels: the clean-checkout proof below is MEASURED on the date and sha it names (local, scratch directory, private Postgres 18 container). The independent deploy and rollback on TEST are PREPARED, NOT RUN: they need a TEST window granted by the coordinator (TEST lock) and produce the only evidence that can lift G02 (`launch-gates/evidence/G02.json`, kind REAL_TEST). Nothing in this file touches an environment.

## 1. What "independent" means here (G02)
| Property | How it is shown | State |
|---|---|---|
| Own repository, own CI | `ci.yml` in this repository; `ci-required` aggregate | CI_VERIFIED (provider main CI green) |
| Builds from declared dependencies only | `libs.lock.json` pins (contracts, pay-contract, patient-identity, engines, ui-components, backend-components `@kiorly/platform`) fetched from their own public repositories by `scripts/bootstrap.mjs`; `npm ci` from the lockfile | MEASURED: builds and all tests pass, BUT one undeclared Marketplace fetch (section 2.1) |
| No Marketplace code or network at build time | the clean-checkout run rewrites every marketplace URL to an invalid host, denies the marketplace checkouts on the machine, audits every URL contacted by git and npm | **NOT MET** (MEASURED): the platform package build fetches the Marketplace schema (section 2.1) |
| Own database, own migrations | `docs/PROVIDER_MIGRATE.md`: empty own database gets the provider ledger; the shared `platform` database is skipped (`SKIPPED_SHARED_LEDGER`) | FIXTURE_TESTED; the separate database on TEST is AH-C2 (not done) |
| Own image and own deploy workflow | `Deploy to kx-test`, image tag `<sha8>-provider-svc`, compose service `platform-provider` | BUILT; DEPLOYED history exists, a clean independent run is not recorded |
| Rollback without Marketplace | `image_tag` re-release of an existing pinned tag, additive migrations only | BUILT; not run for G02 |

## 2. Clean-checkout proof (repeatable)
Script: `scripts/g02-clean-checkout.sh <empty-scratch-dir> <full-sha> [--integration]`. It fetches exactly the sha with a shallow fetch into the scratch dir (no reuse of any local clone, worktree or `node_modules`), runs with its own `HOME`, its own empty npm cache and its own git config, then: `bootstrap`, `npm ci`, `bootstrap --prisma-client`, `bootstrap --check`, typecheck, `prisma generate`, unit tests, build, tree gate, bridge register, data-ownership check, the no-copies guard, derive-schema check, `prisma migrate deploy` plus the boot smoke on a throwaway Postgres 18 container (random port, removed at the end), optionally the whole integration suite, then a sha256 of the build output, then a network audit: the URLs contacted by git and npm must not contain the marketplace repository. Results land in `<scratch>/evidence.tsv` (step, exit code, seconds) with every log under `<scratch>/logs/` and the contacted URLs in `<scratch>/urls-contacted.txt`.

Limits (stated, not hidden): the sandbox cannot block one GitHub path by network rule. The block is (a) a git `insteadOf` rewrite of the marketplace URL to an invalid host (any attempt fails loudly), (b) macOS `sandbox-exec` denial of the marketplace checkouts on the machine (`G02_DENY_PATHS`), (c) the post-run URL audit, (d) the provider smoke itself running with no marketplace peer at all (a stub peer signs requests; marketplace-owned handles answer 503 fail closed). A hosted proof (a CI job on a runner that has never held the marketplace) is the stronger form and is the same script.

### 2.1 Result on provider main `137478c88cc6b6e4227a6410724bfdbe77d90ec3` (25 Dec 2026, MEASURED, Node 26.15, npm 11, Postgres 18)
| Run | Marketplace | Outcome |
|---|---|---|
| Blocked | URL rewritten to an invalid host, checkouts denied | **FAILED at `bootstrap`** (exit 1, step 4 of 21). Every later step that needs `vendor/` fails as a consequence; the failure is the first marketplace touchpoint, not a flake |
| Control | URL allowed, checkouts still denied | `bootstrap`, `npm ci`, prisma client, `bootstrap --check`, typecheck, unit (111 suites, 1,315 tests), build, tree gate, bridge register, data-ownership, no-copies guard (4 of ceiling 4), derive-schema check, `prisma migrate deploy`, boot smoke (PASSED, stub peer, marketplace handles fail closed), integration (108 suites, 810 passed, 2 skipped, 34 todo, 0 failed) all exit 0; build-output digest `0f03cbd5...0e328` (sha256 of the sorted per-file sha256 list of `apps/api/dist`); the only marketplace request in the whole run is ONE `git fetch` of `kiorly-marketplace` (two GET plus three POST of a single upload-pack exchange) |

**Finding (G02 blocker, root cause).** Building the pinned shared package `@kiorly/platform` (`libs.lock.json` `platform` ref, built by its own `tools/libs.mjs` then `tools/dev-setup.mjs`) fetches `apps/api/prisma/schema.prisma` of the **Marketplace repository** at `moved.json` `schemaSource.sha` to generate the Prisma client the package is compiled against. So the provider's build is NOT independent of the Marketplace repository today (CI hides it because the repository is public and reachable). The dependency is compile-time only: the provider's runtime client comes from its own derived schema.

Alternatives examined (not adopted here, all outside this repository):
- compile the package against the provider's own derived schema (274 models): MEASURED not possible, 525 TypeScript errors on 57 model accessors in modules the provider does not even use (`ops`, `enterprise-ops`, `reference-catalogue`, `status`, `passport-v2-g1`, `qualification`, `help`, `sandbox`);
- a second copy of the 591-model schema inside the package: rejected (Write Once, schema has one home);
- the intended fix is the immutable artifact path (ADR-214 / AH-D3): the package built ONCE in its own CI and consumed by the provider as a release asset pinned by SHA-256 (`tools/artifact-fetch.mjs` already exists in the package, additive, dry-run by default); no release asset exists yet (`gh release list` is empty for the package repository), so this needs a publish step in the package repository and an `artifacts` pin in this repository's `libs.lock.json`. Owner: the AH-D3 lane; publishing a release is an external write that needs the coordinator's go.

Until then the honest status of "clean build with only declared dependencies and the Marketplace absent" is NOT MET, and G02 stays NOT PROVEN on that criterion. The script keeps the blocked mode as the default so a re-run after the artifact path lands shows PASS without any change.

### 2.2 Schema derivation without the Marketplace (W309, 26 Dec 2026)
After the platform package became a pinned release asset (`artifacts.platform`), the last Marketplace touchpoint of a clean build was `scripts/derive-schema.mjs`, which fetched the Marketplace repository at the platform's `schemaSource` commit to read two files (`schema.prisma`, `table-database-map.json`). They now come from `libs.lock.json` `artifacts.schemaSource`: a content-addressed release asset (`schema-source-<12 hex>` of `mshall/kiorly-backend-components`, workflow `release-schema-source`, docs `docs/SCHEMA_SOURCE_ARTIFACT.md` there) that the PRODUCER published once, verbatim, with each file's SHA-256 in `SOURCE.json`.
- Install: `node scripts/bootstrap.mjs` downloads the asset (host allowlist, size cap, gzip check), checks the pinned SHA-256, the exact entry list, the recorded file digests and that the recorded Marketplace commit equals the pin (`scripts/schema-source-install.mjs`, offline tests `scripts/schema-source-install.test.mjs`). Nothing is installed on any mismatch.
- Use: `derive-schema` re-verifies the installed files on every run, requires the pinned commit to equal the platform package's `schemaSource` commit (a platform bump without a new schema-source release fails there), then derives exactly as before. The drift check stays meaningful: a changed committed schema, an edited asset, or a pin/platform mismatch each fail (all three exercised locally).
- The result is identical to the live fetch: 274 models, 121 provider-owned at Marketplace `09132404e549` (the existing contract test passes unchanged).
- Rollback: remove `artifacts.schemaSource` from `libs.lock.json`; `derive-schema` then fetches the pinned Marketplace commit as before (exercised locally).
- Not done here: the PRODUCER job still reads the two Marketplace blobs once per release (recorded in `SOURCE.json`); `scripts/duplicate-manifest.mjs` (weekly manifest refresh, not a build or CI step) and the guard's live mode still read the Marketplace by design.

### 2.3 Result with both release assets pinned (26 Dec 2026, MEASURED)
Blocked run (`scripts/g02-clean-checkout.sh <scratch> e77d7c11826fbbcffedc7aeff0493179a5fcdf50 --integration`, Node 26.15.1, npm 11.12.1, Postgres 18 container, marketplace URLs rewritten to an invalid host, marketplace checkouts on the machine denied with `sandbox-exec`):
- Steps exit 0: fetch, layout, bootstrap (platform asset and schema-source asset both installed from their pins), `npm ci`, prisma client, `bootstrap --check`, typecheck, prisma generate, unit (111 suites, 1,315 tests), build, tree gate, bridge register, data-ownership, no-copies guard (4 of ceiling 4), **derive-schema check** (274 models, 121 provider-owned, "pinned schema-source asset"), `prisma migrate deploy`, boot smoke, integration (109 suites in 4 shards, 813 passed, 0 failed), build-output digest `b4b20ac0...811e955`.
- The only failing step is `network-audit`, a known false positive of the script (W270): its text grep matches two npm pack file names (`generated src/generated/kiorly-marketplace.ts`, `openapi/kiorly-marketplace.v1.openapi.json`, both inside pinned shared packages) in `bootstrap.log`. The machine-readable result is clean: `urls-contacted.txt` lists the repositories contacted (workspace, ui-components, pay-contract, patient-identity, contracts, backend-components, this repository) and no Marketplace URL.
- So the criterion "No Marketplace code or network at build time" (section 1) is now MEASURED as met for bootstrap, install, build, test, derive-schema and the boot smoke; the one remaining Marketplace read is the producer's once-per-release blob read (section 2.2). The independent TEST deploy and rollback (section 3) and the 4 no-copies migration entries (section 4) remain open.

## 3. Independent deploy and rollback on TEST: exact steps (PREPARED, NOT RUN)
Preconditions: a coordinator mailbox ANSWER granting a TEST window for this repository and the candidate sha (one window at a time; the W231 release train owns TEST until it reports done); no `Deploy to kx-test` run in progress in any product repository; the launch guard in the workflow stays on.

`scripts/g02-deploy-rollback-plan.sh <candidate-sha8> <previous-pinned-tag> [off|dry-run]` validates the inputs with the workflow's own resolver (`scripts/resolve-provider-tag.sh`) and prints the ordered commands below with the real tags filled in. It runs nothing (`scripts/g02-deploy-rollback-plan.test.sh` pins that and the refusals: floating tag, wrong shape, same image, `apply`).

| Step | Action | Pass criterion |
|---|---|---|
| 0 | window granted, no deploy running, candidate = provider main HEAD short sha | recorded |
| 1 | BEFORE: provider tag, marketplace tag, TEST health (read-only; the applied release environment of the last release run and the smoke artifact `kx-test-smoke.json` carry the tags; exact read method UNVERIFIED until the first run) | values written down |
| 2 | build only: `Deploy to kx-test` with `release=false` | image `<sha8>-provider-svc` pushed, no release job, host unchanged |
| 3 | optional `provider_migrate=dry-run` (plan only; `apply` is outside this plan) | `PROVIDER_MIGRATE status=SKIPPED_SHARED_LEDGER` or `UP_TO_DATE`, exit 0 |
| 4 | independent release: `release=true`, `image_tag=<candidate tag>` (re-release of the exact image from step 2, no rebuild) | only `platform-provider` changes; shared release smoke passes |
| 5 | AFTER release: provider `/health/live`, `/health/ready`, `/health/service`; marketplace tag and health | provider on candidate tag; marketplace tag identical to step 1 |
| 6 | rollback: `release=true`, `image_tag=<previous tag>` (the workflow first confirms the tag exists in the registry) | `platform-provider` back on the previous tag |
| 7 | AFTER rollback: same checks | provider tag equals step 1, health green, marketplace unchanged |

Stop rules: any failure stops the sequence; report the run id; never retry blindly; never run `apply`; never run two dispatches at once (the workflow group already serialises, do not queue).

Known risk to settle before step 6: the previous image must still exist in the registry. The coordinator's closure status records an expired-image failure on the last provider re-release (retention not yet fixed: founder item D-T). Step 1 must therefore name a previous tag and the first action of step 6 (the workflow's registry check) is itself part of the evidence. If the previous tag is gone, the honest result is "rollback BLOCKED by registry retention", not a pass.

## 4. Why a clean build and an independent deploy are not the same as G02 PASS
G02 also names the database and the no-copies rule. The clean build and the deploy/rollback run prove repository, CI, artifact and deploy independence. The four remaining `no-copies` entries (three migration SQL files and `migration_lock.toml`) are applied migration history shared byte-for-byte with the marketplace's split platform migrations; they cannot be consumed from a shared package because a migration is not a module, and they cannot be moved or edited before the validated migration ownership transition (AH-C2, `migrationTransitionValidated`). That transition and the three-database split are owned by the AH-C2 lane. See `scripts/ratchet/README.md`.

## 5. Evidence record (what an operator writes after the window)
Fields for `launch-gates/evidence/G02.json` (`kind: REAL_TEST`, environment `aws-test`, candidate shas and artifact digests, timestamps, test counts, `artifactLink` = the GitHub Actions run links): run ids of steps 2, 4 and 6; provider tag before, after release, after rollback; marketplace tag before and after (identical); health responses after each step; the clean-checkout `evidence.tsv`. The collector and the validator in the Clinic repository (`launch-gates/tools/derive.mjs`) decide whether the record is accepted; nobody sets the gate by hand.
