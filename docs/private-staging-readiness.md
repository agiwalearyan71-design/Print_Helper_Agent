# Private staging deployment readiness

> **Current launch instructions and verification:** see
> [docs/deployment/private-staging-launch.md](deployment/private-staging-launch.md).
> This file is an earlier readiness snapshot. Its database and Playwright status
> predates the latest local integration verification and is not the current
> launch checklist.

Status: **prepared, not deployed**. No cloud service was created, no account was
connected, no migration was applied, and no real document, email or payment was
used.

## Proposed service boundary

- **Vercel Hobby:** static SPA from `apps/frontend/dist`; `/api/v1/*` is a
  same-origin control/API proxy. The proxy is for small JSON/control traffic
  only, enforces origin and method checks, excludes agent routes, and caps the
  body at 64 KiB. `VITE_API_BASE_URL` remains blank.
- **Render Free:** one backend web service. It is suitable for an interactive
  prototype, not durable file storage or a worker. Free services sleep and lose
  local filesystem changes on restart/redeploy, so no quarantine or upload body
  may be written there.
- **Aiven PostgreSQL Free:** staging-only prototype database. It is single-node,
  1 CPU/1 GiB/1 GiB, has no pooling and `max_connections=20`; reserve capacity
  for Aiven's management connections and use one small Prisma pool. This is not
  a production availability or recovery target.

The current backend can use the R2-compatible adapter, but no private bucket,
scanner, or isolated conversion worker has been selected. Therefore hosted
customer uploads remain **disabled**.

## Hosting configuration gates

1. Configure Render with `NODE_ENV=production`, an HTTPS `APP_ORIGIN`, the
   Aiven connection string with `sslmode=require`, and a small
   `connection_limit` (the template uses 5) plus a finite `pool_timeout`.
2. Confirm the Aiven hostname and CA/TLS policy in the provider console before
   entering the URL. Do not weaken certificate or hostname verification to make
   a connection work.
3. Keep `SHOPKEEPER_EMAIL_DELIVERY_ENABLED=false` until the sender domain,
   staging recipient inbox and OTP expiry/replay tests pass. Store Resend and
   database credentials only in the hosting secret store.
4. Set all R2 values only after the bucket is private, access keys are scoped to
   the bucket, lifecycle deletion is configured, and the worker design below is
   approved. Missing R2 configuration must continue to fail closed.
5. Configure Vercel `API_ORIGIN` as a server-side project secret pointing at
   Render. Do not put it in a `VITE_*` variable.

## Upload, quarantine and document-security decision

The Vercel proxy cannot carry document streams. The final design must issue a
short-lived, one-use, shop-scoped upload credential and send the browser stream
directly to private object storage. The backend stores only authenticated
metadata and a durable quarantine object key, then verifies object size and a
server-computed SHA-256 hash.

An isolated, durable worker (paid container/job host or a separately selected
managed scanning/conversion service) must:

1. fetch only quarantine objects using a least-privilege identity;
2. detect the actual format and validate structure, independent of extension or
   client MIME type;
3. run antivirus and fail closed on timeout, scanner outage, malformed input or
   conversion error;
4. write a normalized print-ready artifact and trusted evidence, atomically;
5. make the artifact available only after all evidence is recorded.

Until that worker and its durable storage are selected and exercised with
synthetic fixtures, no hosted customer upload, preview, approval or print path
may be enabled. Render's local disk and a Vercel function are not acceptable
quarantine substitutes.

## Forward-only migration plan

1. Before staging, verify the database identity, owner and emptiness using a
   read-only connection. Never point this process at `print_helper_dev` or
   `print_helper_test`.
2. Take an Aiven backup/export to an approved private location. Record the
   schema and migration checksums.
3. Run `npm exec --workspace=@rn/backend -- prisma migrate deploy` against the
   separately verified staging database, in repository order. Do not use
   `migrate dev`, `db push`, reset, or destructive SQL.
4. Run migration/status and smoke checks, then record the applied migration
   list. Rollback is **fix-forward**: deploy a corrective migration. If an app
   rollback is incompatible, restore the backup into a new database and repoint
   the service; never down-migrate in place.

## Staging test accounts and smoke sequence

Use unique staging-only addresses and synthetic documents. Do not use customer
data or real payment credentials.

- Create one Super Admin and two shopkeeper accounts belonging to different
  shops. Keep Super Admin MFA production-blocked until an approved MFA design
  exists.
- Verify password login, six-digit OTP delivery, wrong/expired/replayed OTP,
  resend cooldown, session expiry/revocation, and shop cross-tenant denial.
- Verify SPA deep links, proxy origin/method restrictions, agent-route
  exclusion, health/readiness and cold-start behavior.
- Verify QR shop selection. Confirm that uploads are rejected while storage and
  scanning are unconfigured. If the upload stack is later approved, use a tiny
  synthetic fixture to test expiry, replay, interrupted transfer, malformed
  format, scanner outage, quarantine cleanup and hash evidence.
- Verify order review concurrency, stale actions, cancellation/expiry, shop
  isolation and audit actor/reason fields.
- Verify server pricing snapshots and client amount tampering. Exercise only a
  provider test double or the explicitly approved cash policy; UPI text,
  screenshots and customer-entered references are never payment proof.
- Verify the manual browser print flow with a mocked `window.print()` and a
  normalized synthetic artifact. Confirm short-lived authorization, duplicate
  click protection, reprint reason capture and success/failure/cancel reporting;
  do not send a physical job.

## Backup, rollback and incident recovery

- Confirm what backup/PITR capability is included in the chosen Aiven plan. If
  it is insufficient, schedule an encrypted `pg_dump --format=custom` before
  every migration and retain an offline recovery copy.
- To contain an incident, disable upload issuance, revoke sessions and print
  authorizations, suspend affected shops, preserve audit/log evidence, rotate
  database/R2/email credentials, and keep quarantined objects inaccessible.
- Restore only into a new verified database/bucket namespace, validate it, then
  repoint the backend. Do not overwrite a live database during investigation.
- Re-enable uploads only after scanner, conversion, authorization and cleanup
  checks pass again.

## Verification snapshot

Passed: backend/frontend/print-agent unit tests; all three typechecks; all three
builds; page tests; Vercel proxy tests; config verification; `npm audit
--audit-level=high`; and `git diff --check`.

Blocked or incomplete: all 11 Playwright E2E tests (Chromium executable is not
installed); database integration suites (the guarded local integration
database rejected the test credential, and no other database was touched);
format check (132 existing warnings); end-to-end customer upload/scanning and
provider-backed payment (no infrastructure/provider selected).

## Deployment decision

**Do not deploy yet.** Critical blockers are the unverified staging database
identity/credentials, absent durable quarantine plus isolated scanner/normalizer,
and unselected payment provider/policy. High-risk follow-ups are missing E2E
browser installation, the formatting gate, and the single-process/in-memory
rate-limit design if more than one backend instance is ever used.
