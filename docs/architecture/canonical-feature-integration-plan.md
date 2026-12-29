# Canonical Feature Integration Plan

Status: read-only integration plan. No feature source, schema, migration, database, or infrastructure was changed while preparing this document.

## 1. Worktree inventory

The supplied baseline is reported as backend 113/113, frontend 33/33, Playwright 11/11, shared proxy 8/8, Vercel proxy 3/3, successful typechecks/builds, and 11 applied migrations. It also reports four known database/schema default differences. These results were not rerun for this planning task.

| Worktree | Branch / HEAD in worktree list | Observed status | Planning consequence |
|---|---|---|---|
| `private-staging` | `integration/private-staging` / `b9741d4` | Dirty; many modified and untracked files, including the canonical migrations and document/pricing/payment/print implementations. | Treat the current working tree as the canonical staging source. Preserve all dirty files. |
| `secure-document-pipeline` | `feature/secure-document-pipeline` / `b9741d4` | Dirty; `document-pipeline/`, customer upload files, worker deployment files and handoff are untracked; `storage/cleanup.test.ts` is modified. | Its feature work is not represented by a branch merge. Review/import exact files only after authorization. |
| `super-admin-mfa` | `feature/super-admin-mfa` / `b9741d4` | Dirty; backend/frontend MFA directories and handoff are untracked. | Its service, tests and UI are not in canonical history. It has no persistence adapter yet. |
| `payment-verification` | No worktree found at the requested path. | Not present. | No payment-verification handoff or isolated implementation was available to inspect. |
| `upi-payments` | `feature/upi-payments` / `e868faa` | Clean. | This is an older, clean related worktree, not a payment-verification handoff. The canonical staging payment files are the usable provider-independent baseline. |

`git worktree list` also shows `admin-settings`, `customer-upload`, `order-approval`, and the main repository worktrees. Their dirty files must not be assumed to be present in either feature branch or in a future merge. The inspection required per-command `safe.directory` overrides because the sandbox Git identity differs from the repository owner; no global Git configuration was changed.

## 2. Handoff and canonical document review

Reviewed:

- `secure-document-pipeline/docs/architecture/secure-document-pipeline-handoff.md`
- `super-admin-mfa/docs/architecture/super-admin-mfa-handoff.md`
- `private-staging/docs/architecture/canonical-print-workflow.md`
- `private-staging/docs/architecture/canonical-migration-plan.md`
- `private-staging/docs/architecture/feature-integration-map.md`

No `payment-verification-handoff.md` was found. The document-pipeline handoff correctly says its in-memory repository and mocked scanner/worker tests do not establish PostgreSQL concurrency or real runtime behavior. The MFA handoff explicitly leaves the Prisma adapter and database-backed atomicity unverified. The canonical documents retain per-file security, manual review, immutable quote, trusted payment and browser-print gates as independent state.

## 3. Exact feature and canonical file inventory

### Document pipeline source (read-only feature worktree)

`apps/backend/src/features/document-pipeline/` contains:

- `types.ts`, `index.ts`
- `upload-session.ts` (standalone repository interface and in-memory implementation)
- `storage.ts` (private R2 adapter and integrity helpers)
- `validator.ts` (format detection and structural validation)
- `scanner.ts` (ClamAV client and scanner readiness/freshness policy)
- `normalizer.ts` (isolated conversion boundary)
- `processor.ts` (scan/normalize/evidence orchestration)
- `print-gate.ts` (standalone print gate and safe-artifact assertion)
- `worker-server.ts` (authenticated bounded worker HTTP server)
- `document-pipeline.test.ts`, `phase2-hardening.test.ts`

Runtime files are `deployment/document-worker/Dockerfile`, `docker-compose.yml`, `clamd.conf`, and `README.md`. Frontend files are `apps/frontend/src/features/customer/CustomerUploadWorkflow.tsx`, `uploadClient.ts`, and `uploadClient.test.ts`.

### Canonical staging components to retain

- Upload credential/session lifecycle: `apps/backend/src/features/documents/upload-sessions.ts`, its unit and integration tests, and `apps/backend/src/features/customer/router.ts`.
- Existing private object storage: `apps/backend/src/features/storage/r2.ts`; lifecycle/retention code: `apps/backend/src/features/storage/cleanup.ts` and storage quota modules.
- Per-file/order persistence and schema: `apps/backend/prisma/schema.prisma`, existing `PrintFile`, `UploadSession`, `PrintOrder`, and the 11 applied migrations.
- Trusted quote and payment state: `apps/backend/src/features/shop/pricing.ts`, `payments.ts`, `payment-lifecycle.ts`, and `upi.ts`.
- Review and print authorization: `order-review.ts`, `order-review-lifecycle.ts`, `browser-print.ts`, `print-lifecycle.ts`, and `apps/backend/src/features/shop/router.ts`.
- Shop UI and API contract: `apps/frontend/src/features/shop/OwnerApp.tsx`, `OrderInbox.tsx`, `BrowserPrint.tsx`, `SetupWizard.tsx`, and `service.ts`.
- Customer entry point: `apps/frontend/src/features/customer/CustomerPortal.tsx` and customer print-options modules.

### Super Admin MFA source (read-only feature worktree)

Backend files: `apps/backend/src/features/super-admin-mfa/{types.ts,crypto.ts,service.ts,index.ts,super-admin-mfa.test.ts}`. Frontend files: `apps/frontend/src/features/super-admin-mfa/{mfaClient.ts,mfaClient.test.ts,SuperAdminMfaPanels.tsx}`. No Prisma repository adapter, route wiring, migration, production bootstrap command, or end-to-end flow is present in this source set.

Canonical auth integration points are `apps/backend/src/features/auth/router.ts`, `session.ts`, `email-otp.ts`, `password.ts`, and the existing auth rate-limit/audit models and services. The canonical router currently keeps Super Admin session creation blocked by `enforceSuperAdminMfaBoundary`; shopkeeper email OTP is a separate established path.

### Payment source availability

There is no payment-verification worktree/handoff. Canonical staging has provider-independent payment state and signature-verification helpers in `shop/payments.ts`, UPI QR construction in `shop/upi.ts`, and payment/onboarding routes in `shop/router.ts`. Razorpay onboarding is explicitly pending/disabled; no vendor-specific signed webhook, merchant credential isolation, refund adapter, or reconciliation worker was found. A shop-generated UPI QR is a payment instruction only and cannot establish verification.

## 4. Dependency map and duplicate reconciliation

```text
Shop QR / customer UI
  -> canonical order + UploadSession + scoped credential
  -> direct streaming host or signed private-object upload
  -> durable quarantine object + canonical PrintFile metadata
  -> bounded worker (format validation -> ClamAV -> normalization -> digest verification)
  -> canonical per-file evidence + trusted page count
  -> canonical server pricing snapshot
  -> manual same-shop review
  -> verified payment policy (only after a provider/policy is approved)
  -> canonical atomic browser-print session and short-lived preview access
```

| Feature implementation | Canonical authority | Integration treatment |
|---|---|---|
| `document-pipeline/upload-session.ts` | `documents/upload-sessions.ts` and Prisma `UploadSession` | Do not copy its session lifecycle/repository as a second source of truth. Implement a Prisma adapter around canonical issuance, atomic consumption, expiry, shop/order binding and the existing verified UUID behavior. Port only independently reviewed quota reservation/stream cleanup logic. |
| `document-pipeline/storage.ts` | `storage/r2.ts` | Keep canonical R2 configuration/client and key ownership. Port reviewed integrity verification and quarantine/derived-object helpers behind its interface. Do not introduce separate credentials/config parsing. |
| `document-pipeline/print-gate.ts` | `shop/browser-print.ts` + print lifecycle | Do not mount its parallel gate. Reconcile any missing safe-artifact/path check into the canonical gate, then make all document and preview routes call that gate. |
| `validator.ts`, `scanner.ts`, `normalizer.ts`, `processor.ts`, `worker-server.ts` | No equivalent worker pipeline in staging | Candidate new modules. Require explicit evidence contract and fail-closed error transitions; worker output must be rechecked by the API before persistence. |
| `CustomerUploadWorkflow.tsx` and `uploadClient.ts` | Existing `CustomerPortal.tsx`, canonical service/API | Port after confirming request/response contracts. Stream binary bytes directly to a configured upload host or narrowly scoped object-store capability; never through the 64 KiB control proxy. Keep order creation, pricing and payment server-owned. |
| MFA `service.ts` / `crypto.ts` | Canonical auth/session/rate-limit/audit layer | Port pure crypto/service logic only after independent review. Add a Prisma repository with atomic conditional updates. Reuse canonical `newSession` only after a verified MFA challenge. Preserve the email OTP shopkeeper path. |
| MFA UI panels | Existing admin login/settings UI | Integrate as a Super Admin-only login challenge and settings/enrollment flow. Do not expose recovery material after one-time presentation or in browser storage/logs. |
| Payment code | Canonical `payments.ts`, `payment-lifecycle.ts`, quote and policy models | Keep canonical immutable quote and payment-attempt records. Add only a selected provider adapter and signed callback boundary after product approval. Never trust customer UPI references/screenshots. |

Shared copies of admin, shop, auth, storage, package and frontend files in feature worktrees are based on their own snapshots. Do not bulk-copy these files or dependency manifests; review path-level hunks and preserve current staging fixes.

## 5. Migration ordering proposal

The canonical staging worktree contains the following 11 migration directories, reported applied and up to date:

1. `202612250001_initial`
2. `202612250002_storage_quota`
3. `202612270001_admin_settings`
4. `202612270002_email_outbox`
5. `202612270003_login_otp_security`
6. `202612280001_document_intake`
7. `202612280002_order_expiry_enum`
8. `202612290001_shop_order_review`
9. `202612290002_trusted_pricing_payment_core`
10. `202612290003_browser_print_sessions`
11. `202612290004_shopkeeper_onboarding`

Do not modify or regenerate these applied migrations. The document pipeline handoff maps its security evidence to existing `PrintFile` fields (`detectedContentType`, source/normalized digests, security state/time, normalized/preview keys, page count and bounded failure code) and uses existing `UploadSession`/quota models. First integrate a thin adapter and compare required DB operations with the schema. If leases, additional evidence, constraints, or indexes are truly required, propose one additive migration after migration 11 and review it against both clean-install and baseline-upgrade states. No such migration is authorized or prepared here.

MFA requires new persistence for enrollment/encrypted secret, last accepted TOTP step, recovery-code hashes/consumption, and hashed login challenges. Proposed only, subject to schema review: the next unused migration identifier after `202612290004` (for example, `202612290005_super_admin_mfa` if document work needs no schema migration). Use same-user foreign keys, unique challenge digest, conditional one-time recovery/challenge consumption, and an atomic monotonic TOTP step update. If document work requires an additive migration first, assign distinct sequential identifiers after reviewing the combined final schema; do not reserve/duplicate IDs casually. No new migration may be applied before separate authorization.

Payment provider integration should first use existing `PaymentAttempt` and `ShopPaymentPolicy` fields. Add a migration only if the selected provider’s tenant credential reference, event/idempotency or refund/reconciliation data cannot fit the reviewed canonical model safely. The four existing schema differences remain documented: DB defaults on `ShopPaymentPolicy.updatedAt`, `ShopPricingSettings.updatedAt`, and `StorageQuota.updatedAt`, plus `Subscription.pricePaise` default 0. Do not alter them as part of feature import.

## 6. Recommended sequential checkpoints

### Checkpoint 0 — Freeze the canonical baseline

- **Source:** current `private-staging` tree and its already applied 11 migrations.
- **Canonical edits:** none until separate integration authorization; capture clean/dirty file inventory and preserve all changes.
- **Exclude:** branch-only assumptions, untracked files not explicitly selected, local `.env`, `.vercel` data and generated secrets.
- **Required checks:** confirm canonical schema/migration status using the already authorized integration database only; no reset or migration-history rewrite.
- **Recovery:** retain the existing database and working tree; rollback is not reset/clean. Any schema correction must be forward-only and separately reviewed.

### Checkpoint 1 — Document persistence adapter and quarantine streaming

- **Import candidates:** document-pipeline `types.ts` only after type reconciliation; selected quota/stream logic from `upload-session.ts`; reviewed storage integrity/key helpers from `storage.ts`; frontend upload client/workflow after API contract review.
- **Canonical modifications:** `documents/upload-sessions.ts`, `customer/router.ts`, `storage/r2.ts`, `storage/cleanup.ts`, customer portal route and feature tests.
- **Exclude:** second session/token authority, `print-gate.ts`, in-memory repository in production, direct Vercel-body streaming, local/ephemeral Render disk.
- **Models:** existing `UploadSession`, `PrintFile`, `PrintOrder`, `StorageQuota`; verify same-shop/order references and deletion semantics.
- **Environment:** private durable R2 (or approved equivalent), scoped access, separate streaming API/upload host, upload size/rate/time limits, retention settings. No secret literals.
- **Tests:** unit validation and stream interruption; PostgreSQL adapter/tenant/replay/concurrency tests; E2E QR-to-right-shop and cross-shop denial; prove 64 KiB proxy is not used for document bodies.
- **Recovery:** keep hosted uploads disabled behind a server-side feature gate until complete; expire abandoned sessions and clean only positively identified owned objects. Revoke capabilities and leave DB evidence for forward recovery.

### Checkpoint 2 — Worker and trusted evidence

- **Import candidates:** `validator.ts`, `scanner.ts`, `normalizer.ts`, `processor.ts`, `worker-server.ts`, `index.ts`, worker Docker/config files, tests. Treat them as candidate code requiring review, not as runtime proof.
- **Canonical modifications:** evidence persistence/claim handling in document services and `PrintFile`; cleanup/quota transitions for source plus normalized/preview artifacts; status serialization in owner dashboard.
- **Exclude:** any success-by-default or mock scanner/converter in production; direct worker exposure to public clients; unsafe source/quarantine preview.
- **Models:** existing PrintFile security/evidence columns; add an additive migration only if an explicitly reviewed persistence requirement is missing.
- **Environment:** private ClamAV endpoint, isolated worker URL/token, version/freshness policy, bounded concurrency/time/memory, private R2 keys. Secrets managed by the selected platform.
- **Tests:** scanner unavailable, timeout, infected/malformed/encrypted/polyglot files, invalid output, digest mismatch, restart and duplicate worker claims; database evidence transaction/race tests; E2E confirms every file must pass.
- **Recovery:** errors remain pending/error/failed and non-printable; do not downgrade evidence or auto-retry uncertain processing. Quarantine objects remain private and are cleaned through reviewed lifecycle jobs.

### Checkpoint 3 — Price and review/print gate reconciliation

- **Import candidates:** selected safe-artifact predicate from `print-gate.ts` only after mapping to canonical policy.
- **Canonical modifications:** `browser-print.ts`, `print-lifecycle.ts`, document routes and owner UI only where actual coverage is absent.
- **Exclude:** a parallel print eligibility system, client page counts/prices, the standalone pipeline's session policy, automatic printing.
- **Models:** existing immutable `OrderPriceSnapshot`, review fields, payment attempts, `PrintJob` and browser authorization models. No model is trusted solely because its row says `passed`; the service must require evidence and durable artifacts.
- **Tests:** quote immutability/tampering, every-file gate, cross-shop access, review/payment/security races, stale/concurrent print-session creation, expiry/replay, settings confirmation, manual outcome and explicit reprint reason.
- **Recovery:** turn off customer intake/print access by server feature flags, revoke short-lived capabilities, keep audit rows, and use forward fixes. `window.print()` never proves physical output.

### Checkpoint 4 — Persistent Super Admin MFA backend

- **Import candidates:** reviewed `types.ts`, `crypto.ts`, `service.ts` and unit tests. Perform independent security review before production integration because TOTP, Base32, AES-GCM key rotation and recovery-code crypto are custom code.
- **Canonical modifications:** add Prisma repository/adapter; wire `auth/router.ts`; connect canonical persistent rate limits and allowlisted audit events; call canonical session creation only after successful challenge verification.
- **Exclude:** email OTP as an MFA substitute for Super Admin; in-memory repository in production; any session cookie or privileged session before successful MFA; unreviewed bootstrap bypass.
- **Models:** additive enrollment, challenge, recovery-code persistence and MFA audit fields/table. Challenge/code/step changes must be conditional atomic DB operations with exact count checks and transactions.
- **Environment:** versioned encryption keyring, active key version and recovery-code pepper in a managed secret store; rotation, backup access and emergency recovery runbook.
- **Tests:** RFC vector, clock skew, replay, concurrent OTP consumption, challenge invalidation/lockout/expiry, recovery one-use, user/role isolation, key rotation/AAD, audit redaction; PostgreSQL multi-client concurrency; E2E enrollment, login and recovery synthetic flows.
- **Recovery:** keep current Super Admin login block until persistence, trusted bootstrap, recovery and runbooks are operational. Do not weaken shopkeeper email OTP.

### Checkpoint 5 — Payment provider and product policy

- **Source:** no provider-specific payment worktree is available. Use canonical `payments.ts`/`payment-lifecycle.ts` as state logic; build a provider adapter only after provider selection.
- **Canonical modifications:** provider-specific checkout initiation, raw-body signature route, merchant account mapping, webhook dedupe/reconciliation/refund handling, and explicit payment status UI.
- **Exclude:** accepting UPI reference/screenshots as verified; enabling pending Razorpay onboarding; putting provider secrets in client/build variables; silently trusting a normalized event without authenticating raw bytes and merchant/account ownership.
- **Models:** existing quotes/payment attempts/policy first; any provider credential reference or reconciliation structure requires a reviewed additive migration only if necessary.
- **Environment:** selected provider’s server-only credentials, webhook secret, per-shop merchant account mapping and test mode. No real credentials in this plan.
- **Tests:** signed/invalid callbacks, replay, wrong merchant/shop, amount/currency mismatch, duplicate payment, refund/chargeback, expiry and reconciliation; provider sandbox E2E only after owner authorization.
- **Recovery:** leave online payment disabled until merchant onboarding and reconciliation are approved. Preserve unknown/duplicate events for review; never auto-mark paid from a customer claim.

### Checkpoint 6 — Combined staging verification

Run the full backend unit and authorized-database integration suites, frontend unit/type/build, Playwright, proxy tests, migration status/schema comparison, security/dependency checks, and `git diff --check`. Integration test harness must target only the verified disposable integration DB. Use synthetic documents, mocked provider endpoints and browser print invocation; never email real users, charge real payments, print real documents, or run against hosted services. The final release decision follows independent review of all Critical/High findings.

## 7. Security review dependencies

- **Custom MFA crypto:** independent cryptography/security review required for TOTP counter and time handling, constant-time comparison, Base32 parsing, AES-GCM nonce/tag/version format, key rotation, recovery-code entropy/hash/pepper, enrollment authorization and downgrade paths. In-memory concurrency tests do not prove PostgreSQL atomicity.
- **Document pipeline:** independently review parsers and polyglot handling, scanner protocol/readiness, archive/OOXML bounds, normalization output, worker authentication and output trust. A test double is not ClamAV/LibreOffice validation.
- **Storage and hosting:** prove bucket privacy, object lifecycle, credential scope, streaming limits, worker network isolation and recovery. The current handoff says R2/ClamAV/worker/always-on streaming host have not been provisioned.
- **Canonical gates:** every download/preview/print route must enforce tenant scope, short-lived auth, all-file evidence, acceptance, active shop and payment policy on the server. No direct object URL or client-supplied status is authoritative.
- **Payments:** provider signatures must be checked over exact raw request bytes; bind event to merchant, shop, order, immutable quote, amount and currency; persist replay/idempotency atomically; audit without logging secrets/raw payloads.
- **Operations:** establish secret rotation, database backup/restore rehearsal, retention, security alerting, incident response, object cleanup and worker update procedures before enabling production data.

## 8. Unresolved product-policy decisions

1. Select payment provider(s), merchant onboarding model, who can authorize per-shop online payment, and the cash collection policy.
2. Define refunds, chargebacks, partial/duplicate payment handling, reconciliation ownership and customer communications.
3. Decide whether manual UPI payment confirmation will ever be allowed and, if so, its explicit audit/evidence model. Until approved, UPI QR remains unverified and cannot satisfy the payment gate.
4. Define supported document formats, per-file/count/size limits, page-count handling for unusual PDFs, password-protected/encrypted document policy, retention, cancellation and appeal behavior.
5. Define the trusted bootstrap authority and user recovery procedure for first Super Admin MFA enrollment and lockout.
6. Decide whether zero-price subscription plans are an intentional policy. Subscription routes copy plan price explicitly; the retained DB default does not provide their pricing input.
7. Approve customer-facing print completion wording and retention for audit, previews and reprints.

## 9. Infrastructure requirements and deployment blockers

Before hosted customer uploads can be enabled, select an always-on streaming API or direct private-object upload design that bypasses the 64 KiB Vercel control proxy; provision durable private quarantine storage; run real ClamAV on a private network; and run the LibreOffice/Poppler worker with no outbound network, bounded resources, timeout, non-root/read-only restrictions and verified temp cleanup. Render Free ephemeral disk is not a quarantine store. The reported worker Docker config is a candidate, not evidence of deployed isolation.

Before MFA can be enabled, the persistent adapter/migration, managed encryption keys and pepper, trusted enrollment bootstrap, independent crypto review, multi-client PostgreSQL race tests and break-glass runbook are outstanding.

Before online payment can be enabled, provider and merchant policy, production adapter/configuration, signed webhook endpoint, replay and reconciliation behavior, and sandbox/production test procedures are outstanding. Keep Razorpay and any manual UPI verification disabled until approved.

No cloud resources, local/hosted databases, real payment services, email delivery or printer were contacted for this plan. No deployment or migration was performed.

## 10. Rollback and recovery principles

- Integrate and release one gated capability at a time. Disable upload/worker or print access at the server when dependencies are degraded; retain quarantine and audit evidence.
- Treat additive migrations as forward-only. Do not drop/reset/rewrite the 11 applied migrations. Rehearse backup restore separately before any production migration; normal rollback is application gating plus a reviewed forward migration.
- MFA must fail closed for Super Admin until ready, while preserving shopkeeper email OTP. Prepare an audited operator recovery path before enrollment is enabled.
- Payment outage or ambiguous provider results remain pending/unknown for reconciliation. Do not re-run charges or accept customer evidence to force a pass.
- Browser print uncertainty requires an explicit operator decision and new audited reprint attempt; do not automatically retry.

## 11. Authorization boundary

This document is a preparation artifact only. Actual file integration, schema changes, migrations, provider setup, MFA enablement, runtime provisioning, database testing beyond the reported baseline, and deployment each require their own explicit authorization and review. Do not merge/cherry-pick feature branches or treat their untracked files as included automatically.

## 12. Super Admin MFA integration status (2026-12-29)

The `feature/super-admin-mfa` source files have now been compared and copied as
reviewed code into this worktree. Canonical integration adds a Prisma adapter,
`202612290005_super_admin_mfa`, auth challenge routes, enrollment/settings routes,
one-off interactive bootstrap, and frontend login/settings panels. The existing
fail-closed Super Admin MFA gate remains active unless the explicit feature
setting is enabled; shopkeeper email OTP continues through its existing route.

This integration is **not deployment-ready**. The migration is not applied, and
the PostgreSQL concurrency suite has not been run against the new schema. The
source handoff had only in-memory concurrency tests; those do not establish
database atomicity. No independent cryptography review report was present in the
source worktree. The custom TOTP/Base32/AES-GCM implementation therefore remains
subject to independent security review before any remote privileged access.
Do not enable the setting or bootstrap a real administrator until the migration,
database race tests, key custody/rotation, and recovery procedure are reviewed.
