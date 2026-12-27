# Applicant routes `/me/provider-applications` (F-02, V20.2 s05)

Owner: Provider Services (the OB-14 applicant portal owner). Evidence label: FIXTURE_TESTED (unit, fakes); not deployed, not integration-tested.

The Business mobile onboarding client calls `/api/v1/me/provider-applications...`. Before this change no service served them (CODE-READ in the V20.2 s05 audit, finding F-02).

| Route | Behaviour |
|---|---|
| `GET /me/provider-applications` | `{ applications }`: the applications of the signed-in person's portal drafts (newest first, withdrawn included) |
| `GET /me/provider-applications/:id/activation-gates` | `{ gates }` with `blockingReasons` (the engine's `blockedBy` codes) |
| `POST /me/provider-applications/:id/documents` | JSON `{ taskKey, fileName, mimeType, contentBase64 }` (5 MB, sniffed, scanned) via the portal upload; `{ evidenceRef }` |
| `POST /me/provider-applications/:id/tasks/:taskKey/evidence` | `{ evidenceRef }` must be the person's own current upload for that task; same reference twice is a no-op; attaches as PARTNER |

Rules: ownership comes from the open applicant draft of the signed-in person only; foreign, closed and unknown ids answer the same 404; the portal flag `kiorly.provider_applicant_portal` switches the routes (off fails closed); nothing here can verify a task or decide activation; no new table.

Client follow-up (not done here, different repo): the client documents a multipart upload with a 10 MB limit, the server takes JSON base64 with 5 MB (the portal rule). The client needs a provider origin (`PROVIDER_API`, as `src/workspace/platform.ts` has) and the JSON upload.
