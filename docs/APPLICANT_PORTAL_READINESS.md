# Applicant portal (`kiorly.provider_applicant_portal`): upload safety and abuse control

Owner: Provider Services. Scope: OB-14 routes (`/api/v1/applicant/**`) and the F-02 adapter (`/api/v1/me/provider-applications/**`). Synthetic data only in every test.

## Upload pipeline (every document, in this order, each step refuses before the next)

1. Flag on, draft owned by the caller (or a live assist grant): anyone else gets the same `404 APPLICANT_DRAFT_NOT_FOUND`.
2. Task is a requested document task, upload allowed in the current status, size at most 5 MB (base64 length checked before decoding), not empty.
3. Type sniffed from the bytes (PDF, JPEG, PNG, HEIC); the declared MIME type must match.
4. Content bounds (`applicant-upload-inspect.ts`): image header stating more than 100 MP or 20 000 px a side (decompression bomb), PDF over 50 pages, PDF active content (`/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile`, `/OpenAction`, `/RichMedia`, `/XFA`), a PDF without `%%EOF`, script or HTML markers inside an image or PDF (polyglot). Codes `FILE_IMAGE_TOO_LARGE`, `FILE_PDF_TOO_MANY_PAGES`, `FILE_ACTIVE_CONTENT`, `FILE_POLYGLOT`, `FILE_MALFORMED`.
5. Malware scan, FAIL CLOSED (`scanOrRefuse`): `KX_WIRE_MALWARE=true` uses the provider-agnostic `malware_scan` port (an approved engine only); otherwise the local scanner (`clamd-scanner.ts`, ClamAV `clamd` over INSTREAM, no external provider, no byte leaves the host). Infected: `422 FILE_REJECTED_BY_SCAN`. Scanner down, timeout, garbage reply, clamd `ERROR`, or no scanner allowed: `503 SCAN_UNAVAILABLE`, nothing stored.
6. Only a CLEAN file is stored (AES-256-GCM before it reaches the storage adapter) and attached as evidence; a Kiorly person verifies, never this service.

## Scanner configuration

| Variable | Meaning | Default |
|---|---|---|
| `APPLICANT_MALWARE_SCANNER` | `clamd` or `mock` | `clamd` when `APPLICANT_CLAMD_HOST` is set or the environment is production-like (`KIORLY_ENV` prod or pilot), else `mock` (EICAR only, developer machines and unit tests) |
| `APPLICANT_CLAMD_HOST`, `APPLICANT_CLAMD_PORT` | clamd TCP address | `127.0.0.1`, `3310` |
| `APPLICANT_CLAMD_TIMEOUT_MS` | per scan, 500 to 60 000 | `10000` |

In a production-like environment the mock is never used: asking for it makes every upload answer `503 SCAN_UNAVAILABLE`.

Deployment requirement (TEST and LIVE hosts, owned by the deploy owner, not by this repo): a `clamav/clamav` sidecar container on the private network of the provider service, signature database refreshed by freshclam, `StreamMaxLength` at least 8 MB, port 3310 reachable only from the provider service, no published port. Until the sidecar exists on a host, uploads on that host answer 503 (the flag may be ON; the portal is then usable up to the document step). Container choice is local and open source; a managed engine can replace it behind the same port only after a recorded approval.

## Abuse control (per signed-in person and bucket, Postgres limiter shared by every instance)

`429 RATE_LIMITED` with `retryAfterSec`. Per person: read 240/min, write 120/min, start 10/hour, upload 30 per 10 min, assist-code redemption 10 per 15 min (the only guessable secret), consultant 30 per 10 min. A refused hit is not counted. Applies to both route families through `ApplicantRateLimitGuard`.

## Tests

`src/applicant-portal/clamd-scanner.unit.spec.ts`, `applicant-upload-inspect.unit.spec.ts`, `applicant-limits.unit.spec.ts`, `test/applicant-portal-hardening.int.spec.ts` (synthetic clamd on a private port, the EICAR test string, outage, bounds, isolation, rate limits, audit content, four locales) next to the existing `test/applicant-portal.int.spec.ts`. No real malware, no real ClamAV, no real documents.
