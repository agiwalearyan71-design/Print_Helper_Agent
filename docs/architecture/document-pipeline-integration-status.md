# Document Pipeline Internal Integration Status

Status: internal foundation only. Customer upload and document processing remain disabled. No customer routes, worker listener, or frontend upload workflow are mounted by this integration.

## Worktree review

- Target: `integration/private-staging`, `D:/Ashish/projects/Print-Helper-worktrees/private-staging`.
- Read-only source: `feature/secure-document-pipeline`, `D:/Ashish/projects/Print-Helper-worktrees/secure-document-pipeline`.
- Both worktrees had existing uncommitted files. The source worktree was only read; no source feature file, migration, or database was modified.
- Reviewed the canonical feature plan, security remediation register, and `secure-document-pipeline-handoff.md`.

The Claude feature-review details were not included in the supplied task, so this integration is based on direct code review and tests. It does not claim to address unprovided audit findings.

## Imported and adapted files

From `apps/backend/src/features/document-pipeline/`:

- `types.ts`
- `validator.ts`
- `scanner.ts`
- `normalizer.ts`
- `processor.ts`
- `worker-server.ts`
- `phase2-hardening.test.ts`, copied as `document-processing-hardening.test.ts` and extended for scanner outage/timeout

Added/adapted in canonical staging:

- `apps/backend/src/features/document-processing/index.ts`
- `apps/backend/src/features/document-processing/storage-adapter.ts` and tests
- `apps/backend/src/features/document-processing/persistence.ts` and tests
- `apps/backend/src/features/document-processing/service.ts`
- `apps/backend/src/features/document-processing/document-processing.test.ts`
- `apps/backend/src/features/storage/r2.ts` gains an internal bounded processed-artifact write and HEAD operation using the existing canonical client/configuration.

The original source pipeline test suite was not bulk-copied because it also tests the source worktree's parallel upload-session repository and print gate.

## Canonical services kept authoritative

- UploadSession issuance, UUID validation, one-time credential consumption, expiry and shop/order ownership remain in `features/documents/upload-sessions.ts`. The source worktree's upload-session repository was excluded.
- Storage uses the existing `features/storage/r2.ts`, `storage/policy.ts`, `readR2Config()` and canonical `documents/<order UUID>/<object UUID>` key format. The source worktree's second R2 configuration/client and local-storage implementation were excluded.
- Processing claims use Prisma `PrintFile` and its `order.shopId` relation. The service obtains object keys and source metadata from a locked, tenant-scoped database row; no client key is an authorization credential.
- Browser printing remains governed by `features/shop/browser-print.ts`. The source worktree's parallel print gate was excluded.
- Pricing, payment eligibility, review state and all 11 existing migrations are unchanged.

## Internal components and fail-closed behavior

- Actual bytes are checked against file size, detected format, extension, declared MIME and supported document structure. OOXML entry-count, uncompressed-size, expansion-ratio, encrypted entry, unsafe path, macro, external-reference and embedded executable checks are retained.
- ClamAV scans fail closed on unavailable service, timeout, malformed response, infection, excessive size, stale definitions and future-dated definitions. Production processor construction requires real scanner and converter modes, canonical R2 storage and an explicit scanner readiness/freshness callback.
- The processor defaults to disabled. It is not constructed by app bootstrap and has no route caller. Mock evidence is rejected by persistence regardless of environment.
- HTTP converter responses must include SHA-256 headers that match the returned PDF and preview bytes. Derived artifacts are re-read and hashed through canonical R2 before the processor can return success. Storage-verification exceptions clean up both derived objects.
- Processor page counts come from the validated normalized PDF structure, never from a converter-supplied count. This currently uses a structural regex, not an authoritative PDF page parser; therefore the canonical persistence adapter rejects this `structural_regex` method. No file can reach `securityStatus=passed` through the integrated processor until trusted page counting is supplied.
- `claimDocumentForProcessing()` locks and claims only an uploaded file matching the requested file, order and shop. Completion updates are conditional on that same file still being uploaded and scanning. Mock, incomplete, stale, cross-order, cross-shop or structurally counted evidence does not transition to passed.
- Worker server code is imported as a factory only. It is not started or wired to an API. The source Docker command targets this factory module, which contains no listener startup or real LibreOffice executor; the supplied worker container therefore is not accepted as a runnable converter deployment. No worker runtime files were copied.

## Persistence and proposed schema work

The adapter uses existing `PrintFile` fields when recording pending/error/failed state and printable facts (`detectedContentType`, source `sha256`, `securityStatus`, `securityCheckedAt`, `normalizedKey`, `normalizedContentType`, `normalizedSha256`, `previewKey`, `pageCount`, `failureCode`). Existing `PrintFile` relation to `PrintOrder` provides the tenant join. No Prisma schema, migration or database was changed.

Existing fields do not durably record scanner names/versions, definition timestamps, source and normalized scan times, converter identity/version, page-count method, preview digest/size, or a digest/version of the complete evidence record. These are needed for durable provenance and review. Proposed additive migration, only after separate authorization:

`202612290005_document_processing_evidence` — create one-to-one `DocumentProcessingEvidence` keyed by unique `fileId` with restrictive FK to `PrintFile`; fields `evidenceVersion`, `validatorVersion`, source and normalized scanner name/version/mode/definition timestamp/scan timestamp, converter name/version/mode, `pageCountMethod`, `previewSha256`, `previewBytes`, `evidenceSha256`, and `createdAt`. Require modes to equal `real` for passed records; enforce SHA-256 hex shape, positive preview size, supported evidence version, trusted page-count method, and one evidence row per file. The persistence transaction should create this row and update `PrintFile.securityStatus` together. The migration must follow `202612290004_shopkeeper_onboarding`; do not edit or replay prior migrations.

The proposal is not applied. Runtime-derived artifact cleanup must also be extended to delete exact DB-recorded normalized and preview keys before a future pipeline writes such artifacts.

## Security test coverage

New document-processing tests cover unsupported/malformed/oversized/path-traversing inputs, archive expansion, disabled-by-default processor, production mock rejection, scanner readiness failure, source SHA mismatch, malware rejection, converter failure, malformed normalized output, converter digest-header mismatch, canonical order-scoped keys, and ignoring converter-supplied page counts.

Imported hardening tests cover worker auth, request bounds, worker timeout/temp cleanup, worker output validation, mock scanner production rejection, ClamAV readiness/freshness, scanner unavailability and timeout, malformed scanner replies, PDF active/polyglot content, PNG malformation and OOXML traversal. Persistence tests cover shop-scoped claim lookup, stale transition rejection, real-evidence mapping, and rejection of mock evidence. Existing canonical `browser-print.test.ts` continues to cover normalized-only artifact authorization, missing authorization and tenant-scoped lookup.

Tests use synthetic documents, synthetic malware outcomes, mocked R2/provider/worker responses and local mock sockets only. No real malware, customer documents, external services or physical printing were used.

## Not integrated or not verified

- No public upload route, endpoint, upload feature flag, frontend workflow, order creation, session issuance wiring, direct streaming host, or worker bootstrap was added.
- Quota reservation is not wired to an upload/processing lifecycle. Do not expose upload until reservation, completion, release and expiry are atomic with DB file state.
- No quarantine/release path is enabled. No artifact is printable from this integration because trusted page-count evidence is not produced and persistence rejects current structural counts.
- No real R2 bucket, ClamAV daemon, LibreOffice/poppler execution, container network isolation, worker token, runtime timeout/resource limits, retention job for derived artifacts, or hosted streaming host has been provisioned or tested.
- The source worker factory does not include the real converter executor or a listening entry point. A reviewed runnable isolated worker must be supplied before any future activation.
- Customer-facing route and UI wiring, database-backed processing concurrency, evidence migration review, scanner/converter provenance persistence, cleanup/retry integration, and route-level cross-tenant tests remain future tasks.
- Claude's detailed isolated-feature audit remains a dependency when supplied. No MFA or payment work was integrated in this phase.

## Verification record

- Full backend suite, including PostgreSQL integration tests through `apps/backend/scripts/run-tests.mjs`: **26 files, 143 passed, 0 failed, 0 skipped**. The guard validated and used only the authorized local `print_helper_integration_test` database.
- Internal document-processing subset: **4 files, 25 passed** as included in the full run. Tests use synthetic fixtures and local mock worker/scanner sockets.
- Frontend unit suite: **8 files, 33 passed, 0 failed, 0 skipped**.
- Backend typecheck and production build: **passed** (pinned Prisma client generation succeeded).
- Frontend typecheck and production build: **passed**.
- Shared proxy tests: **8 passed**; Vercel proxy tests: **3 passed**.
- `git diff --check`: **passed**.

The first sandbox frontend test attempt failed before tests ran because Vite could not open a temporary config file. The test suite passed after a narrowly scoped filesystem permission was granted. One initial R2 adapter test accidentally constructed the canonical client without its synthetic client injection and attempted an external TLS connection; the factory was corrected to accept the existing client as a test seam, and the full suite passed. No external storage endpoint was successfully contacted.
