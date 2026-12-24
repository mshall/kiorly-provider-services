# Document intelligence (onboarding): how documents are read

Flag: `kiorly.onboarding_document_intelligence` (launch-locked; lifting the lock is a founder gate, never done by code).

## What it does and does not do
- It READS an applicant document that was already uploaded, scanned CLEAN and stored encrypted: text recognition (Arabic, English, French, Spanish), document-type classification, field extraction (name, business name, number, issue and expiry dates, issuing authority), a page-quality assessment and a per-field confidence.
- It NEVER verifies. Every answer carries `advisory: true`, `decisionRequired: true`, `humanVerificationRequired: true` and `statement`: authenticity `NOT_ASSESSED`, identity `NOT_ASSESSED`, credential `NOT_VERIFIED`, approval `NOT_DECIDED`. No field is ever marked verified. Tamper checks are `NOT_PERFORMED`.
- A person reviews every reading (confirm or correct each field). A correction is stored beside the machine value; the machine value is never overwritten.

## Engines (replaceable)
`DocumentEnginePort` (workspace `platform/engines/document-engine.ts`, package `@kiorly/engines`) is the interface: `info`, `health`, `recognise`. This service registers:
| Engine | Mode | Notes |
|---|---|---|
| `TesseractEngine` | `LOCAL` | Default. Tesseract 5 CLI in the same image, models ara+eng+fra+spa, run without a shell in a private 0700 temp folder that is always removed, PDFs rasterised with poppler (`pdftoppm`), at most `KX_DOC_INTEL_MAX_PAGES` pages. No network, no external provider. |
| `FixtureEngine` | `FIXTURE` | Development and tests only. Never reads the bytes. Resolvable only outside production and only when `KX_DOC_INTEL_MODE=fixture`. Every answer is labelled FIXTURE with a "test data only" notice. |
A vendor engine would be another `DocumentEnginePort` implementation; it resolves only when explicitly approved (`ENGINE_NOT_APPROVED` otherwise).

## No silent fabrication
If no engine can run (not installed, unhealthy, switched off, fixture refused) the API answers `409 DOC_INTEL_UNAVAILABLE` with a `reason` (`NO_ENGINE_CONFIGURED`, `ENGINE_UNHEALTHY`, `FIXTURE_NOT_ALLOWED`, `ENGINE_NOT_APPROVED`) and the notice key `docIntel.notice.unavailable`. It never returns made-up values.

## API (admin onboarding, all behind the flag)
- `POST /api/v1/admin/onboarding/partners/:id/document-intelligence` `{ documentRef }` reads one applicant document of that connection.
- `GET  /api/v1/admin/onboarding/partners/:id/document-intelligence/:documentId` the stored reading and review.
- `POST /api/v1/admin/onboarding/partners/:id/document-intelligence/:documentId/review` `{ decisions: [{ action: CONFIRM | CORRECT, field, value?, reason? }] }`.
- `GET  /api/v1/admin/onboarding/partners/document-review-queue` connections with readings awaiting review (no values in the list).
Errors: 404 `DOCUMENT_NOT_FOUND` (also for another organisation's document), 409 `DOCUMENT_NOT_SCANNED_CLEAN`, 409 `DOCUMENT_INTEGRITY_FAILED`, 422 `DOCUMENT_TYPE_NOT_READABLE` (for example HEIC), 409 `DOC_INTEL_ENGINE_FAILED`, 422 `INVALID_REVIEW`.

## Data handling
- Extracted values (the personal data) are stored only as an AES-GCM encrypted blob (`encryptField`) inside the Kiorly-only `PartnerConnection.verification` record; the clear part holds non-personal metadata (kind, quality verdict, route, engine id and version, languages, region, times, review state).
- Never in the partner-writable `readiness` snapshot, audit lines, logs or the list endpoints.
- Retention: `KX_DOC_INTEL_RETENTION_DAYS` (default 90) after reading; the hourly purge deletes the encrypted blob and keeps the metadata (`purgedAt`).
- Residency: the engine runs inside the service's own host; `KX_DOC_INTEL_REGION` is recorded as provenance. Nothing leaves the host.

## Configuration
`KX_DOC_INTEL_ENGINE=auto|off`, `KX_DOC_INTEL_MODE=fixture` (non-production only), `KX_DOC_INTEL_TESSERACT_BIN`, `KX_DOC_INTEL_PDFTOPPM_BIN`, `KX_DOC_INTEL_MAX_PAGES` (3), `KX_DOC_INTEL_TIMEOUT_MS` (60000), `KX_DOC_INTEL_CONCURRENCY` (2), `KX_DOC_INTEL_RETENTION_DAYS` (90), `KX_DOC_INTEL_REGION`. Names only; no secrets.

## Known limits (measured on synthetic pages, see the team's benchmark note)
Arabic-Indic digits and heavily degraded Arabic labels are read poorly: those fields come back with low confidence or flags and route to manual review. Blurred pages are detected and sent back for replacement. Classification wording is tuned on synthetic pages and is not validated on real documents. HEIC is not read.

## Private object storage for applicant documents (platform 0.10.0)
Applicant documents (written by the applicant portal, read by document intelligence) sit behind the `STORAGE` token, provided by `platform.storageAdapter()` in both modules. Default `STORAGE_MODE` (unset, `fs` or local) keeps the encrypted local vault: nothing changes until the environment is set. With `STORAGE_MODE=s3` the S3-compatible blob store is used; bytes are encrypted with the application key before they reach the provider, on top of server-side encryption, and an incomplete configuration fails closed (`NEEDS_HUMAN`, never a local fallback).
Environment names (no values here): `STORAGE_MODE=s3`, `OBJECT_STORE_BUCKET`, `OBJECT_STORE_REGION`, `OBJECT_STORE_SSE=kms`, `OBJECT_STORE_SSE_KMS_KEY_ID`, `OBJECT_STORE_KEY_PREFIX=applicant-portal`; optional `OBJECT_STORE_PROVIDER` (`aws` | `huawei-obs` | `s3-compatible`), `OBJECT_STORE_ENDPOINT`. Credentials come from the container or instance role, never from the repository.
BLOCKED by a human: creating the bucket, the KMS key and the IAM identities (scoped identities T-01..T-04, founder/infra step). Least-privilege policy: see `docs/S3_BLOB_STORE.md` in kiorly-backend-components. Nothing in this repository creates or changes cloud resources.
