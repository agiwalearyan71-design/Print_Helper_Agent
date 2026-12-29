# Feature integration map and hosting feasibility

Status: planning only. No source or migration integration was performed.

## Worktree inventory

| Branch/worktree | State | Reuse | Redesign / do not copy | Dependencies and tests |
|---|---|---|---|---|
| feature/admin-settings — admin-settings | Dirty at b9741d4. Modified auth/backend/frontend/proxy/config files, deleted rate-limit.ts, untracked api/, scripts, Vercel files and local .vercel metadata. These changes are absent from private-staging. | Committed OTP/admin baseline. Review proxy policy and guarded test launcher as a file-level diff. | Exclude .env, .vercel contents and unrelated dependency churn. Do not bulk-copy package-lock or assume dirty changes are integrated. | Review exact file list, then port selected security work as an explicitly reviewed patch and run the guarded backend, proxy and frontend checks in staging. |
| feature/customer-upload — customer-upload | Dirty at e868faa; migration, documents module, agent receive/quarantine code and docs are untracked. | Print-option validation, stream backpressure tests, token-digest and local quarantine/cleanup concepts. | Replace in-memory relay with persistent sessions/durable private quarantine. File metadata belongs on PrintFile, not as order-level uploadState. Its security-result interface has failure-only success semantics; do not invent scan success. No physical printing. | Depends on canonical model, durable host/storage and security pipeline. Retain relay/quarantine tests; add restart/multi-instance, interrupted/resume, replay, tenant and byte/hash cases. |
| feature/order-approval — order-approval | Dirty at e868faa; approval migration/module/tests/docs untracked. | Conditional accept/reject, idempotent response and audit patterns. | Replace order-level securityStatus with every-file gate and ready-only PrintJob with claim/execution states. Remove unverified UPI print eligibility. | Depends on safe files, server price, payment contract. Retain approval tests; add cross-shop, payment/security race and concurrent accept tests. |
| feature/upi-payments — upi-payments | Clean at e868faa; no implementation/migration/test found. | Nothing found. | No provider behavior to copy; never mark a customer reference verified. | Requires provider selection, signed callbacks, amount/currency equality, idempotency and reconciliation tests. |
| security/secure-uploads-manual-approval — main repository | Dirty at e868faa, with security migration/document modules plus unrelated tool directories. | Structural validation, ClamAV interface, fail-closed release predicate and tests; review safe-preview protocol. | Replace reviewStatus/claimedDeviceId coupling with canonical review/job model. Do not treat current non-leased claim/download as final. Rework buffered processing/object lifecycle for bounded durable storage. | Depends on persisted PrintFile and upload quarantine. Retain validation/ClamAV tests; add scanner outage, conversion, digest and every-file tests. Exclude unrelated untracked tool directories. |
| origin/feature/printer-integration and origin/feature/print-settings | Remote refs at e868faa; no worktrees or changed feature implementation found. | Existing local print-option calculations may inform UI. | No printer agent, spooler, pairing, or third-party connector is planned for the initial release. | Keep historical branch code out of initial release; browser print flow uses canonical order/security/payment authorization. |
| origin/feature/windows-print-agent | Remote ref at 0210107; no worktree. Inspected main loop is heartbeat-only. | No agent implementation is needed for initial release. | No job claim, spooler, dedupe ledger or result reporting. | Requires atomic claims, secure download, spooler idempotency and uncertain-result reconciliation tests. |
| integration/private-staging | Clean at b9741d4. | Use its committed baseline and migrations. | Does not include any other worktree’s uncommitted files. | No merges or edits have occurred. |

## Integration order and gates

1. **Admin security:** Review the precise dirty admin-settings diff against b9741d4. Select relevant files/tests individually; transfer through a reviewable patch/file-level change, never by assuming a Git merge includes dirty files. Exclude .env, .vercel contents and unrelated package churn. Verify selected auth/proxy changes.
2. **Contract/schema:** Agree to canonical-print-workflow.md and create additive migrations from the staging baseline. Stage 1 preserves FileStatus (uploaded, deleted, pending, failed), PrintFile.objectKey, deleteAfter and bytes Int, plus PrintOrder.amountPaise and paidAt. Add upload sessions and fail-closed per-file security metadata only; uploaded means storage completion, never scan success. Keep existing storage cleanup behavior. Pricing snapshots and authoritative payment records come later. Do not copy old 202612260001_* migrations. Test clean install and baseline upgrade.
3. **Customer intake:** Bind upload session to shop/order; stream to durable quarantine; create PrintFile after exact byte/hash completion. Preserve baseline PrintFile storage fields and use nullable additions for legacy rows. Default security state to pending; status uploaded is not a security result. Keep cleanup operating on objectKey/deleteAfter and extend it before derived artifacts are written. Add restart, replay, tenant and fail-closed tests.
4. **Security processing:** Structural validation, scan, isolated conversion and safe preview. Only successful, durable artifacts can pass. Test malware, outage, malformed content and conversion timeout.
5. **Pricing/payment:** Server quote and immutable snapshot; provider verification and audited manual cash only. Test amount tampering, signatures, event replay, refunds and duplicate attempts. UPI reference remains unverified.
6. **Shop review:** Same-shop manual accept/reject. A job can appear only when every file is safe, the owner accepted, shop is active and required payment is verified.
7. **Browser printing:** Add shop-scoped short-lived print-view authorization after every file passes security, the shopkeeper accepts the order, and required payment is verified. Show a clear preview and print settings, require settings confirmation, guard concurrent initiation and double clicks, then use the normal browser/Windows print dialog. Require explicit audited shopkeeper confirmation after printing and an audited reason for every reprint. Do not claim physical-print verification, enforce printer selection, or promise duplicate-copy prevention.
8. **Frontends/staging and production rollout:** Integrate customer and shopkeeper status views after API contracts stabilize. Verify streaming, private print access, tenant boundaries, payment/security gates, concurrent initiation, manual confirmation, reprint audit and rollback in staging before production rollout.

## Test plan

- **Database:** fresh additive migration and baseline upgrade; verify existing PrintFile storage transitions, cleanup and quota behavior; verify fail-closed security defaults, composite tenant FKs, checks, idempotency, query/index behavior and claim races.
- **Upload:** size boundary, over-limit, disconnect/resume, restart/multi-instance, token replay/expiry, wrong shop, actual digest and storage outage.
- **Security:** malformed files, malware, scanner unavailable, conversion failure/timeout, corrupt output, preview access and all-files gating.
- **Review/payment:** cross-shop owner, repeat and concurrent review, server pricing tampering, provider signature/replay/idempotency, amount mismatch, refund/failure and audited cash verification.
- **Browser print:** unauthorized/cross-shop and expired/replayed access, payment/security/review gate failures, concurrent initiation and duplicate clicks, preview/settings confirmation, audit actor/time, manual post-dialog confirmation, reprint reason/gates, and uncertain-dialog handling. Explicitly test that window.print() and dialog closure never mark an order completed.
- **Release gate:** no browser event or client callback can self-set scan-passed, payment-verified, review-accepted or print-completed. Only an explicit audited same-shop shopkeeper confirmation may record that the shopkeeper reports completion. Cross-shop requests reveal no object existence; browser print access remains shop-scoped and short-lived.

## Browser printing milestone

The initial release uses the normal browser print preview and Windows print dialog. It requires no printer pairing, Windows application, QZ Tray, PrintNode, or other third-party connector.

- Require malware/document validation for every file, manual shopkeeper acceptance, and verified payment whenever the shop policy requires it before granting print-view access.
- Authorize each print view to the authenticated shop and order with a short-lived capability; never expose durable public document URLs.
- Show a clear document preview and settings summary. Require shopkeeper confirmation of copies, paper size, colour and duplex before opening the browser print dialog.
- Serialize print initiation per order. Use an idempotency key, single-active attempt, clear in-progress state and guarded action to handle concurrent requests and double clicks.
- Treat window.print() and dialog closure only as browser events. Neither proves physical printing, identifies/enforces printer selection, nor prevents screenshots, saved copies or every duplicate physical copy.
- After the attempt, require a separate explicit shopkeeper confirmation and append an audit record with actor, time and attempt. Describe it as a shopkeeper report, never printer-verified completion.
- Reprints require a new audited attempt, explicit reason, fresh short-lived authorization, and all existing security, acceptance, payment, shop and settings checks.

Acceptance tests: cross-shop, expired and replayed access is denied; unpaid, unaccepted or unsafe orders cannot open print view; concurrent starts and duplicate clicks do not create parallel attempts; settings confirmation is required; window.print() and dialog closure do not complete the order; manual confirmation is audited; reprints require a reason and repeat all gates; print content never has durable public access.

## Hosting feasibility

Use Vercel Hobby for static frontend delivery and small JSON control requests. The repository's shared proxy has a 64 KiB body cap. Vercel Functions document a 4.5 MB default body cap; the larger 20 MiB option is not sufficient for a 25 MiB upload and is not a Hobby solution. Large document bodies must not pass through the Vercel proxy.

Practical safe options:

- A paid, always-on streaming Node API with private durable quarantine storage; or
- Browser upload to private object storage using a short-lived, one-use server-authorized capability, followed by backend verification of actual object size/hash and quarantine processing.

Keep objects private and unavailable for download until release. Run malware scan/conversion in an isolated resource-limited worker with timeouts and concurrency caps. Persist job/transfer state; do not rely on an in-memory Map. No printer-agent network channel or shop-PC listener is part of the initial browser-print release.

Render Free is not suitable for durable quarantine or an always-on processor: free web services spin down after 15 minutes idle, take about a minute to wake, lose local filesystem changes on spin-down/restart, cannot attach persistent disks, and have a monthly hour allowance; free background workers are unavailable. Aiven PostgreSQL Free is single-node with 1 CPU, 1 GiB RAM/disk, a 20-connection cap, no pooling and no 99.99% SLA; inactive services may be powered off. Treat those tiers as prototype/dev only, not a production durability/availability plan. Select paid durable storage, processing and database capacity before enabling real uploads.

References: [Vercel Function limits](https://vercel.com/docs/functions/limitations), [Render Free limitations](https://render.com/docs/free), [Aiven PostgreSQL Free tier](https://aiven.io/docs/products/postgresql/concepts/pg-free-tier).

## Unresolved decisions

- Streaming API host, private object storage, lifecycle, size/time limits and restart behavior.
- Payment provider(s), manual cash authority, refunds and chargebacks.
- Server page-count and pricing rules for every file type and print option.
- Upload/quarantine/audit retention and cancellation policy.
- Browser print-view retention, short-lived access duration, manual confirmation wording and reprint audit policy.
- Whether private staging is prototype-only or needs production availability guarantees.
