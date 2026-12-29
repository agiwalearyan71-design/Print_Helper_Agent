# Canonical migration plan

Status: proposed only. No migration was generated or applied.

## Baseline and legacy branch migrations

Use committed integration baseline b9741d4. Its migration history is:

1. 202612250001_initial
2. 202612250002_storage_quota
3. 202612270001_admin_settings
4. 202612270002_email_outbox
5. 202612270003_login_otp_security

The clean integration worktree has those migrations and does not include admin-settings uncommitted changes.

Do not copy these feature migrations based on e868faa:

- 202612260001_customer_upload_metadata adds uploadState and file metadata to PrintOrder.
- 202612260001_manual_order_approval adds payment/security/approval enums and fields plus a ready-only PrintJob.
- 202612260001_secure_document_review adds reviewStatus and claimedDeviceId to PrintOrder, extends FileStatus and adds file scan/artifact fields.

Their full names differ but numeric prefixes match. More importantly, they overlap and are not a coherent chain. Replace them with migrations based on the committed staging schema. Before deployment, inspect each target database’s _prisma_migrations and backup state. A migration already applied to a shared database cannot be silently deleted or replaced; this review does not establish whether any non-local target has applied them.

## Proposed ordered migration sequence

Names are proposals and must be generated/reviewed from the final schema. They follow the latest committed baseline date.

### 202612280001_document_intake

This first migration is genuinely additive. Add UploadSessionStatus and FileSecurityStatus; do not alter or extend the existing FileStatus enum. Add UploadSession and its token/session indexes and same-shop/order constraints. Add only nullable PrintFile intake metadata, a non-null securityStatus with default pending, and any safe updatedAt default needed for existing rows. Add the composite uniqueness needed for same-shop/session references without changing baseline columns.

Preserve PrintFile.objectKey, deleteAfter, bytes Int, status FileStatus, createdAt, existing relations and storage indexes. Preserve PrintOrder.amountPaise Int and paidAt DateTime? with their current meanings. Existing PrintFile rows remain readable: new nullable metadata stays null and securityStatus defaults to pending. No row is backfilled to security-passed. Do not add pricing, payment, review, or print-job models in Stage 1.

Keep the existing cleanup contract: rows with status uploaded and due deleteAfter have objectKey deleted, then storage deletion/quota transitions are confirmed through the existing lifecycle. Stage 1 does not write normalized or preview objects. A later migration and code deployment must extend retention cleanup and quota accounting for derived keys before those objects are created.

Review generated SQL for additive enum/table/column/index/FK/constraint operations only. Do not drop, rename, replace, or widen baseline fields or enums. Do not copy any incompatible migration from another worktree.

### 202612280002_pricing_review_payment_and_audit

Add pricing enums and ShopPricingRule/OrderPriceSnapshot, then ReviewStatus, PaymentMethod, PaymentAttemptStatus and AuditActorType enums. Add review fields on PrintOrder, ShopPaymentPolicy, PaymentAttempt and OrderAuditEvent. Keep existing PrintOrder.amountPaise and paidAt unchanged; the immutable snapshot and authoritative payment records are additive. A trusted payment verification may update paidAt as a compatibility projection, but legacy paidAt values never establish verified status without trusted reconciliation. Add composite actor/order relations, payment idempotency/provider-event unique keys, review/payment/audit indexes and checks for review actor/time, nonnegative amount and verified timestamp.

Keep payment state independent from order state. Do not infer payment verification from a user reference or legacy paidAt until provenance is established. Unknown payments remain pending. No policy may turn an unverified UPI reference into verified.

### 202612280003_browser_print_authorization

Add browser-print attempt state and short-lived authorization records, with composite order/shop/job FKs, hashed tokens, unique idempotency keys, expiry indexes, and constraints preventing multiple active print initiations for one order. Support an explicit reprint flag/reason and append-only audit records. Do not add device claims, agent tokens, spooler dispatch keys, or printer-agent authorization.

Only issue print-view access after accepted review, all-file security pass, active shop, and required verified payment. Keep access scoped to the authenticated shop/order and short-lived. The shopkeeper confirms preview/settings before invoking the browser dialog. Completion requires a separate audited manual confirmation; window.print() and dialog closure are not evidence of physical printing. Reprints create a new audited attempt and repeat all eligibility gates.

Concurrent attempts must serialize on the order and use idempotency plus a single-active-attempt constraint. Browser behavior cannot guarantee printer selection, prevent all duplicate copies, or establish physical output. No automatic retry follows uncertain dialog behavior.

## Constraints, backfills and verification

PostgreSQL can enforce row-local checks, unique values, indexes, FKs and same-shop composite references. It cannot enforce provider signatures, object-store integrity, that malware scanning ran, payment amount equality across a related quote, or complete cross-table dispatch eligibility. Application transactions must verify those conditions.

For each migration test: clean fresh database, upgrade from committed baseline with representative legacy states, duplicate/replayed keys, cross-shop FK attempts, concurrent browser print initiation and payment callbacks, constraints/indexes, and old-app compatibility. Validate Prisma schema/client and compare resulting database schema. Audit checksums/history before deployment.

Data handling:

- Legacy uploaded files remain unsafe until actual bytes are verified and scanned.
- Legacy pending or ambiguous uploads remain blocked/expire; metadata does not prove object existence.
- Legacy customer UPI references remain unverified.
- Legacy accepted orders do not receive browser print access automatically.
- Preserve audit/payment/quarantine evidence.
- No destructive column, enum or table removal is included.

## Rollback and compatibility

These migrations are additive. Deploy code that tolerates new nullable/defaulted fields before requiring them or enabling dispatch. Roll back application behavior by disabling upload/payment/review/dispatch routes while leaving schema and audit records. Use a forward fix for schema issues. Database restore must use a verified, rehearsed backup and is not a routine schema rollback. Never auto-retry a browser print attempt after an uncertain dialog outcome.
