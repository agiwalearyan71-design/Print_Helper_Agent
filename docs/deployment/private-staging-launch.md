# First private staging launch plan

Status: **prepared, not deployed**. No cloud account was connected by this task,
no deployment was made, and no hosted database or service was contacted. The
owner-provisioned Aiven `print-helper-staging` service is treated as an
unverified external target until its identity and TLS are checked in a separate
authorized step.

## Launch decision

Do not open the staging site to testers yet. Super Admin MFA code is now
integrated into canonical login, persistence, and the admin security panel. The
additive migration has passed on the local disposable integration database but
has not been applied to Aiven. Do not enable it in hosting until it is reviewed
and applied there. Initial enrollment requires the trusted interactive operator bootstrap;
there is no remote enrollment bypass. Document processing remains foundation
code only, not wired into customer orders. No hosted customer upload, document
review, or browser-print path is ready.

## Source tree and exact deployment inputs

The intended source is branch `integration/private-staging` in the
`Print-Helper-worktrees/private-staging` worktree. The deployment source must be
the complete reviewed working tree, not only the branch tip. At preparation time
there are pre-existing modifications and untracked paths in `api/`, `apps/`,
`deployment/`, `docs/`, plus root `vercel.json`, `wrangler.toml`, and package
files. The current target inventory is 39 modified files, one tracked deletion,
and 85 untracked paths. Seven untracked migrations extend the schema through
`202612290005_super_admin_mfa`; document-processing, upload-session, shop
workflow, MFA, test-harness, and deployment modules are also untracked.
One tracked file, `apps/backend/src/features/auth/rate-limit.ts`, is deleted in
the working tree. Every path shown by `git status --short` is in scope for source
review, including that deletion. A Git deployment that only checks out the
committed branch tip will omit required changes and untracked modules/migrations.

Before launch, review the exact local changes and arrange an approved immutable
source snapshot including all required tracked and untracked files. This task
does not authorize committing, pushing, or deploying. Do not include local `.env`
files or local integration fixtures.

The following inventory block is historical context from an earlier preparation
snapshot. Preserve and review every current entry; `D` is a tracked
working-tree deletion that needs review, `M` is a modified tracked file, and `??`
is an untracked file that Git-based deploys otherwise omit. Regenerate the exact
final inventory with `git status --short --untracked-files=all` immediately
before staging; command output is authoritative.

```text
M  .gitignore
M  apps/backend/.env.example
M  apps/backend/package.json
M  apps/backend/prisma/schema.prisma
M  apps/backend/src/app.test.ts
M  apps/backend/src/app.ts
M  apps/backend/src/config/env.ts
M  apps/backend/src/db/client.ts
M  apps/backend/src/db/database.integration.test.ts
M  apps/backend/src/features/admin/admin.integration.test.ts
M  apps/backend/src/features/admin/router.ts
M  apps/backend/src/features/auth/auth.integration.test.ts
M  apps/backend/src/features/auth/auth.test.ts
M  apps/backend/src/features/auth/email-otp.ts
M  apps/backend/src/features/auth/password.ts
D  apps/backend/src/features/auth/rate-limit.ts
M  apps/backend/src/features/auth/registration.ts
M  apps/backend/src/features/auth/router.ts
M  apps/backend/src/features/auth/session.ts
M  apps/backend/src/features/customer/router.ts
M  apps/backend/src/features/notifications/email.test.ts
M  apps/backend/src/features/notifications/email.ts
M  apps/backend/src/features/shop/router.ts
M  apps/backend/src/features/shop/shop.integration.test.ts
M  apps/backend/src/features/storage/cleanup.test.ts
M  apps/backend/src/features/storage/r2.ts
M  apps/backend/src/features/storage/storage.test.ts
M  apps/backend/src/server.ts
M  apps/frontend/src/features/auth/LoginForm.tsx
M  apps/frontend/src/features/shop/OwnerApp.tsx
M  apps/frontend/src/features/shop/service.ts
M  apps/frontend/src/services/adminApi.ts
M  apps/frontend/tests/admin.spec.ts
M  deployment/pages-proxy.mjs
M  deployment/pages-proxy.test.mjs
M  package-lock.json
M  package.json
?? api/v1/[...path].mjs
?? apps/backend/docs/customer-upload-foundation.md
?? apps/backend/docs/pricing-payment-foundation.md
?? apps/backend/docs/private-staging-deployment.md
?? apps/backend/prisma/migrations/202612280001_document_intake/migration.sql
?? apps/backend/prisma/migrations/202612280002_order_expiry_enum/migration.sql
?? apps/backend/prisma/migrations/202612290001_shop_order_review/migration.sql
?? apps/backend/prisma/migrations/202612290002_trusted_pricing_payment_core/migration.sql
?? apps/backend/prisma/migrations/202612290003_browser_print_sessions/migration.sql
?? apps/backend/prisma/migrations/202612290004_shopkeeper_onboarding/migration.sql
?? apps/backend/scripts/compare-integration-schema.mjs
?? apps/backend/scripts/deploy-integration-migrations.mjs
?? apps/backend/scripts/run-tests.mjs
?? apps/backend/scripts/verify-integration-db.mjs
?? apps/backend/src/db/integration-database.test.ts
?? apps/backend/src/db/integration-database.ts
?? apps/backend/src/features/document-processing/document-processing-hardening.test.ts
?? apps/backend/src/features/document-processing/document-processing.test.ts
?? apps/backend/src/features/document-processing/index.ts
?? apps/backend/src/features/document-processing/normalizer.ts
?? apps/backend/src/features/document-processing/persistence.test.ts
?? apps/backend/src/features/document-processing/persistence.ts
?? apps/backend/src/features/document-processing/processor.ts
?? apps/backend/src/features/document-processing/scanner.ts
?? apps/backend/src/features/document-processing/service.ts
?? apps/backend/src/features/document-processing/storage-adapter.test.ts
?? apps/backend/src/features/document-processing/storage-adapter.ts
?? apps/backend/src/features/document-processing/types.ts
?? apps/backend/src/features/document-processing/validator.ts
?? apps/backend/src/features/document-processing/worker-server.ts
?? apps/backend/src/features/documents/upload-sessions.integration.test.ts
?? apps/backend/src/features/documents/upload-sessions.test.ts
?? apps/backend/src/features/documents/upload-sessions.ts
?? apps/backend/src/features/shop/browser-print.test.ts
?? apps/backend/src/features/shop/browser-print.ts
?? apps/backend/src/features/shop/onboarding.ts
?? apps/backend/src/features/shop/order-review-lifecycle.ts
?? apps/backend/src/features/shop/order-review.test.ts
?? apps/backend/src/features/shop/order-review.ts
?? apps/backend/src/features/shop/payment-lifecycle.ts
?? apps/backend/src/features/shop/payments.test.ts
?? apps/backend/src/features/shop/payments.ts
?? apps/backend/src/features/shop/pricing.test.ts
?? apps/backend/src/features/shop/pricing.ts
?? apps/backend/src/features/shop/print-lifecycle.ts
?? apps/backend/src/features/shop/upi.test.ts
?? apps/backend/src/features/shop/upi.ts
?? apps/backend/src/features/storage/canonical-schema.test.ts
?? apps/frontend/src/features/auth/challengeClock.test.ts
?? apps/frontend/src/features/auth/challengeClock.ts
?? apps/frontend/src/features/shop/BrowserPrint.tsx
?? apps/frontend/src/features/shop/OrderInbox.tsx
?? apps/frontend/src/features/shop/SetupWizard.tsx
?? apps/frontend/src/features/shop/service.test.ts
?? apps/frontend/src/services/authOtp.test.ts
?? apps/frontend/tests/auth-otp.spec.ts
?? apps/print-agent/src/quarantine.test.ts
?? apps/print-agent/src/quarantine.ts
?? deployment/private-staging-backend.env.example
?? deployment/private-staging-frontend.env.example
?? deployment/vercel-proxy.test.mjs
?? docs/architecture/canonical-feature-integration-plan.md
?? docs/architecture/canonical-migration-plan.md
?? docs/architecture/canonical-print-workflow.md
?? docs/architecture/document-pipeline-integration-status.md
?? docs/architecture/feature-integration-map.md
?? docs/architecture/security-remediation-register.md
?? docs/deployment/private-staging-launch.md
?? docs/private-staging-readiness.md
?? vercel.json
```

The first 11 migrations are the existing baseline. Migration
`202612290005_super_admin_mfa` is additive and has been applied only to the
verified local disposable integration database; it remains pending on Aiven.
Review it with the following canonical history before separately authorizing
application:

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
12. `202612290005_super_admin_mfa` (local applied; hosted pending review/application)

The reviewed SQL sequence is forward-only DDL, indexes, constraints, enums,
triggers, and the initial storage-quota row. No `DROP`, `TRUNCATE`, or
`DELETE FROM` operation is present. The `OrderPriceSnapshot` immutability trigger
and payment/print indexes are part of the security baseline; do not remove them.
The previous read-only schema comparison recorded these SQL defaults that
Prisma's canonical model does not fully express: `ShopPaymentPolicy.updatedAt`,
`ShopPricingSettings.updatedAt`, `StorageQuota.updatedAt`, and
`Subscription.pricePaise` defaulting to zero. Current subscription creation
paths explicitly supply the selected plan's `pricePaise`, so the fallback is not
used by those paths. Keep reviewing this if any new subscription creation path
is added; the default alone is not evidence of payment or billing verification.

## Build and service settings

Use repository root `.` as the monorepo root for both projects. The root
`package-lock.json` is authoritative. Use Node 26.x: the installed local runtime
used for this verification is Node 26.13.1, the root `engines.node` range accepts
Node 26, and the hosting dashboards support the 26 line. Set Vercel's project
Node.js version to `26.x`; the root engine range also selects the 26 major. Set
Render `NODE_VERSION` to its current 26.x patch (26.15.1 in the current Render
runtime documentation) and confirm that value when the service is created. Do
not leave the Render version implicit.

### Cloudflare Pages (primary)

- Project root: repository root (`.`).
- Build command: `npm ci && npm run build:pages`.
- Build output directory: `apps/frontend/dist`.
- Functions directory: `functions/` (the checked-in `api/v1/[[path]].js`
  function invokes `deployment/pages-proxy.mjs`). Keep `apps/frontend/public/_routes.json`
  so only `/api/v1/*` invokes Functions.
- Node.js build version: use the repository-supported Node 26 line. Confirm the
  exact Pages build image before launch.
- Pages production variables: `API_ORIGIN` and `CONTROL_PROXY_TOKEN` are
  server-side variables only. Build variables are `VITE_API_BASE_URL=` and
  `VITE_ADMIN_PREVIEW=false`.
- Use the checked-in `wrangler.toml` as the reviewed build-output declaration;
  do not use `wrangler pages deploy` until the owner authorizes a deployment.
- Attach a Cloudflare Access self-hosted application to the custom staging
  hostname and every Pages hostname/alias that can serve this project. Use an
  allow policy for named tester email identities and a deny-by-default policy.
  Test the production hostname, `*.pages.dev` hostname, preview/deployment
  aliases, root, deep links, and `/api/v1/*` through Access.
- Disable or restrict preview deployments and do not share unprotected preview
  URLs. Access protection is hostname-based, so enumerate every active alias in
  the Access application or prevent those aliases from serving the project.

The Pages Function preserves the shared controls: same-origin mutation Origin,
`CONTROL_PROXY_TOKEN`, normalized route checks, agent-route exclusion, 64 KiB
JSON body limit, no-store responses, secure cookie forwarding, redirect denial,
and JSON-only upstream responses. It is not a file-upload or document-stream
proxy.

### Vercel fallback

- Root directory: repository root (`.`); include files outside the root.
- Framework preset: Other; use the checked-in `vercel.json`.
- Node.js Version setting: `26.x` for builds and the API Function.
- Install: `npm ci`.
- Build: `npm run build:pages`.
- Output: `apps/frontend/dist`.
- Preserve the rewrite order: `/api/v1/*` to `api/v1/[...path].mjs`, then the
  asset-safe SPA fallback. Do not replace API handling with a broad rewrite.
- `API_ORIGIN`: server-side only, exactly the HTTPS Render origin (no credentials,
  path, query, or trailing API route).
- `CONTROL_PROXY_TOKEN`: Vercel server-side Function secret matching Render.
  Never use a `VITE_` prefix.
- Build variables: `VITE_API_BASE_URL` empty (same-origin `/api/v1`) and
  `VITE_ADMIN_PREVIEW=false`.
- Apply Vercel Deployment Protection to every deployment and alias, limit it to
  named testers, and verify it protects pages and API function requests. Confirm
  the selected account permits the needed restriction; a private-looking URL is
  not access control.

The control proxy accepts small JSON requests only (64 KiB maximum), rejects
foreign or missing mutation Origin, blocks agent routes, disallows redirects and
non-JSON upstream responses, and uses no-store. It is not for file streams.

### Render

- Node web service; root directory `.`.
- Set `NODE_VERSION=26.15.1` (or the current supported 26.x patch shown by
  Render when provisioning; do not rely on an implicit default).
- Build: `npm ci && npm run build -w @rn/backend`.
- Start: `npm run start:api`.
- Health check path: `/api/v1/health/ready`.
- Leave `PORT` platform-provided. `apps/backend/src/server.ts` reads it and binds
  to `0.0.0.0`.
- Set `NODE_ENV=production` and `APP_ORIGIN` to the exact HTTPS Vercel origin.
- Set `CONTROL_PROXY_TOKEN` to the same high-entropy secret as Vercel. Production
  control API requests without it are rejected. Render health paths remain
  available for platform probes. `/api/v1/agent/*` is a separate device-key
  surface and is blocked by the Vercel proxy.
- Store `DATABASE_URL` only in Render's secret store. Do not trust arbitrary
  `X-Forwarded-For` or set Express `trust proxy` without a reviewed proxy chain.
- Never use Render local disk as durable document storage or quarantine.

Render direct-access boundary: the Express app requires `CONTROL_PROXY_TOKEN`
for all normal `/api/v1` control routes and checks the exact Pages origin. Health
routes remain public for platform probes, and `/api/v1/agent/*` is a separate
device-key surface. Cloudflare Access does not automatically protect the
provider's `onrender.com` hostname. Do not treat that hostname as private or
share it. Before launch, either restrict it with an approved Cloudflare edge
pattern/tunnel and corresponding Access policy, or record direct backend access
as an unresolved staging security blocker. Test direct control calls without
the proxy token and direct agent calls separately.

## Environment checklist

Use `deployment/private-staging-backend.env.example` and
`deployment/private-staging-frontend.env.example` only as name/value-shape
references. Enter actual values in provider secret stores, never tracked files.

| Name | Where | Requirement |
| --- | --- | --- |
| `NODE_VERSION` | Render | `26.15.1` (current supported 26.x patch at preparation; verify when creating service) |
| `NODE_ENV` | Render | `production` |
| `PORT` | Render | Platform supplied; do not hard-code |
| `APP_ORIGIN` | Render | Exact HTTPS Cloudflare Pages origin |
| `CONTROL_PROXY_TOKEN` | Render and Cloudflare Pages Function runtime | Same independently generated high-entropy secret; rotate both together |
| `API_ORIGIN` | Cloudflare Pages Function runtime | HTTPS Render origin only |
| `DATABASE_URL` | Render | New staging-only Aiven URL, URL-encoded credentials, TLS and certificate checks, small pool |
| Aiven CA file | Render secret file | CA from the Aiven owner; mounted path referenced by Prisma `sslrootcert` |
| `SESSION_COOKIE_SECURE` | Render | Omit for default `true` or explicitly set `true`; never false in production |
| `OTP_SECRET` | Render | Dedicated random value at least 32 characters; stable across restarts |
| `SHOPKEEPER_EMAIL_DELIVERY_ENABLED` | Render | `false` until sender/account/mailbox flow is approved; set true only with OTP settings complete |
| `RESEND_API_KEY` | Render | Server-side Resend secret; never Pages/browser |
| `EMAIL_FROM` | Render | Sender on a verified Resend domain |
| `ADMIN_NOTIFICATION_EMAIL` | Render | Optional controlled staging inbox |
| `VITE_API_BASE_URL` | Cloudflare Pages build | Empty string |
| `VITE_ADMIN_PREVIEW` | Cloudflare Pages build | `false` |
| `RN_ADMIN_USERNAME`, `RN_ADMIN_PASSWORD` | One-off bootstrap only | Never persistent service env; do not run production bootstrap before MFA and an approved procedure |
| `SUPER_ADMIN_MFA_ENABLED` | Render | `false` until migration review/application and PostgreSQL race tests pass; then `true` with every key below present |
| `MFA_ACTIVE_KEY_VERSION` | Render | Active version identifier such as `v1` |
| `MFA_ENCRYPTION_KEYS` | Render secret store | Versioned JSON keyring; each value is a random 32-byte key encoded as 64 hex characters |
| `MFA_RECOVERY_PEPPER` | Render secret store | Independent random secret of at least 32 characters; never reuse other keys |
| `MFA_ISSUER` | Render | Authenticator display label |
| `MFA_BOOTSTRAP_AUTHORIZED` | One-off interactive process only | Set to `true` only for the local operator enrollment command; never persist in hosting |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Nowhere for this launch | Leave absent; hosted upload pipeline is not enabled |
| `TEST_DATABASE_URL`, `TEST_EMAIL_RECIPIENT` | Local test only | Never set on hosted services or point at Aiven |

Prisma is pinned to 6.19.3. Use Aiven URL parameters `sslmode=require`,
`sslaccept=strict`, `sslrootcert=<mounted CA file path>`,
`connection_limit=5`, and `pool_timeout=10`. URL-encode reserved characters in
credentials and query values. Never set `sslaccept=accept_invalid_certs` or
disable TLS. Verify the actual connection certificate/hostname policy before
staging data is used. Size the Prisma pool for all simultaneous Render instances.
See the [Prisma 6 PostgreSQL connection docs](https://www.prisma.io/docs/orm/v6/overview/databases/postgresql)
and [Render secret-file docs](https://render.com/docs/configure-environment-variables).

No browser-visible variable may contain database credentials, proxy token,
OTP secret, Resend key, or admin bootstrap password. The templates contain only
placeholders and do not enable delivery while the feature flag is false.

## Reviewed Git staging procedure

The current worktree is intentionally dirty. Before creating a deployment
commit, the owner must review `git status --short --untracked-files=all`, inspect
every `M`, `D`, and `??` entry, and create a separate immutable review snapshot.
The snapshot must include the root package files, `apps/backend/`,
`apps/frontend/`, the required migration directories, `api/`, `functions/`,
`deployment/`, `docs/`, `vercel.json`, `wrangler.toml`, and the root lockfile.
It must preserve the reviewed deletion of `apps/backend/src/features/auth/rate-limit.ts`
only if the replacement is present and reviewed.

Do not stage `.env`, `.env.*` except the checked-in `.env.example` files,
database URLs, certificates, secret files, `node_modules/`, `dist/`,
`.vercel/`, `playwright-report/`, `test-results/`, coverage, temporary files,
local test fixtures, or generated Prisma/client artifacts. Confirm `git diff
--check`, backend/frontend tests, builds, and proxy tests on the exact snapshot.
Only after owner approval should the owner run `git add` for the reviewed paths,
inspect `git diff --cached`, commit on the approved branch, and push. This task
does not stage, commit, or push anything.

## Aiven setup and forward-only migration procedure

The database owner must create a separate, empty Aiven PostgreSQL staging
database and dedicated least-privilege application role. Do not reuse local or
production databases/credentials. Before a write, verify the host, actual
database name, role, owner, schemas and empty user-table state over a read-only
connection. Record non-secret identifiers. Save the official Aiven CA as a
Render secret file and verify TLS first. Take/confirm a recoverable backup.

After the exact source snapshot and target are approved, run from repository root
in a one-off process where `DATABASE_URL` is set only to that verified staging
database:

```powershell
npm exec --workspace=@rn/backend -- prisma migrate status
npm run db:deploy --workspace=@rn/backend
npm exec --workspace=@rn/backend -- prisma migrate status
```

Never use `migrate reset`, `migrate dev`, `db push`, rollback SQL, or local test
fixtures in staging. Record migration status without the URL. If a migration
fails, stop and investigate; do not mark it resolved manually. Recovery is a
reviewed forward-only fix or restore to a new verified database and repoint.
Do not attempt destructive in-place rollback. No hosted database was contacted
or created during this preparation.

## Administrator bootstrap and synthetic accounts

`apps/backend/src/scripts/bootstrap-admin.ts` creates an initial Super Admin
only when none exists; it hashes the password and refuses a second bootstrap.
Set the MFA keyring and pepper in the one-off process environment, run the
existing admin bootstrap using a newly generated password, then enroll MFA
before enabling remote app sign-in:

```powershell
npm run admin:bootstrap --workspace=@rn/backend
$env:MFA_BOOTSTRAP_AUTHORIZED='true'
npm run admin:mfa-bootstrap --workspace=@rn/backend
Remove-Item Env:MFA_BOOTSTRAP_AUTHORIZED
```

The `admin:mfa-bootstrap` script requires an interactive terminal, an existing
enabled Super Admin username, the target `DATABASE_URL`, and the MFA keyring.
It displays the one-time authenticator URI only in that trusted terminal, asks
for the current code, activates MFA, then prints ten recovery codes once. Store
them in an approved private secret store. Do not capture terminal output in
logs or notes. Do not run bootstrap before migration `202612290005_super_admin_mfa`
is reviewed and separately applied to the verified staging database. Remove
bootstrap-only values from the process environment afterward; never persist the
admin password or `MFA_BOOTSTRAP_AUTHORIZED` in Render.

After MFA is enrolled and tested, provision at least two synthetic shopkeepers
in distinct shops through the authenticated admin workflow. Use controlled test
inboxes and synthetic addresses. Do not import local test rows or reuse real
credentials.

## Resend OTP

After account provisioning is ready, verify the sending domain in Resend, create
a server-side API key, select exact `EMAIL_FROM`, and identify a controlled
staging mailbox. Set `OTP_SECRET` to a dedicated random value and enable
`SHOPKEEPER_EMAIL_DELIVERY_ENABLED=true` only for an approved staging check.
Verify delivery, six-digit expiry, wrong-code limits, resend cooldown, replay
rejection, session creation/revocation and secret-free logs. Do not run the
`email:test` script against a real recipient without separate authorization.

## Private access and features intentionally unavailable

1. Protect the Cloudflare Pages custom hostname, production `pages.dev`
   hostname, preview/deployment aliases, root, deep links and API Function
   paths with Cloudflare Access named-tester policies. Verify anonymous
   requests are denied on every hostname. Keep Vercel Deployment Protection
   configured only for the fallback project.
2. Keep Render control requests behind `CONTROL_PROXY_TOKEN`; test direct Render
   calls without it. Health paths are intentionally public for platform probes
   and return status only.
3. Preserve exact Origin checks, secure host-only `HttpOnly; SameSite=Strict`
   cookies, session revocation, OTP, rate limits and shop tenant authorization.
   Do not broaden CORS.
4. Customer upload issuance and document processing remain unavailable. The
   document-processing module is internal foundation code with no mounted route,
   startup integration, durable quarantine, or trusted hosted scanner/converter.
   Test scanners/converters are not malware validation evidence. Leave all R2
   variables absent.
5. Manual UPI references/screenshots are not verified payment. Razorpay
   checkout/webhooks are not integrated or configured. Do not mark such records
   paid or print eligible.
6. Browser printing remains unavailable until a normalized trusted artifact,
   manual acceptance and authoritative payment gate are integrated. A browser
   print dialog cannot prove physical output or exact copy count.
7. Keep production Super Admin sign-in blocked unless MFA is enabled with all
   managed keys configured and an enrolled account. Password verification alone
   only creates a short-lived challenge; TOTP or a one-use recovery code is
   required before a privileged session is created.
8. Do not assume feature flags exist: the product has no general feature-flag
   system. Only claim controls that are present and tested.

### Authentication session policy

Shopkeepers authenticate with username/password and email OTP at sign-in. Their
session cookie is persistent and host-only, with a 24-hour absolute lifetime and
a 12-hour inactivity timeout. Ordinary order review, viewing, acceptance,
rejection and browser-print preparation do not prompt for another OTP. A
suspended or disabled account revokes the session immediately. Network errors
and backend cold starts are treated as service errors and do not clear the
cookie.

Super Admin sessions are separate: password plus enrolled authenticator-app
TOTP or one authorized recovery code is required, with an 8-hour absolute
lifetime and 30-minute inactivity timeout. Sensitive MFA settings require fresh
reauthentication. Password-only Super Admin access remains fail-closed.
Shop profile and payment-destination changes require the current password in
the same request; ordinary order actions do not.

Cloudflare Access, the proxy secret, authentication, and backend authorization
are separate layers. Do not treat the Render URL as hidden or protected by the
frontend URL. The direct `onrender.com` control surface remains a blocker until
an approved Cloudflare edge/tunnel or equivalent Access-aware restriction is in
place.

## Smoke checklist after gates are cleared

- Confirm Deployment Protection on root, a deep link, and proxy/function paths.
- Check Render liveness and readiness; readiness must be green only after the
  staging database and schema are ready.
- Verify direct Render control calls without the proxy token fail; Vercel calls
  pass; token is absent from browser bundles, browser requests, and logs.
- Check proxy 64 KiB cap, Origin restrictions, agent-route exclusion, no-store,
  cookie round-trip, and SPA fallback.
- Confirm no R2 config, no upload proxying, and only intended public shop data.
- With provisioned synthetic shopkeepers, test email OTP, wrong/expired/replayed
  codes, cooldown, session expiry/revocation and cross-shop denial.
- Test onboarding/pricing gates, quote snapshot and client amount-tampering
  rejection. Use no live payment credentials or customer evidence.
- Confirm upload, scanning, payment-provider and printing paths remain
  inaccessible until separately approved.
- Inspect sanitized logs for any credentials, cookies, OTPs, URLs, tokens, or
  document content.

## Rollback and incident response

- Keep the deployment ID, approved source snapshot identity, migration status
  and backup evidence in the private record.
- For an app regression, remove tester access first. Route Vercel/Render to a
  reviewed app version only if it is compatible with the current forward-only
  schema.
- Never down-migrate. If the prior app cannot read the new schema, restore a
  backup to a new verified Aiven database, validate it, then repoint Render.
- If a credential may be exposed, restrict access, revoke sessions, rotate the
  Vercel/Render token in both secret stores, rotate affected database/Resend
  credentials, and inspect sanitized audit records. Do not put secrets in notes.
- If documents are enabled in a later release, deny quarantine access and
  preserve incident evidence; this release has no hosted document flow.

## Verification before launch

For this preparation snapshot, local verification completed with backend
unit tests at **22 files, 129 passed, 0 failed**; guarded PostgreSQL
integration at **27 files, 155 passed, 0 failed, 2 skipped** (the two MFA
database tests are enabled separately with `RUN_SUPER_ADMIN_MFA_DB_TESTS=true`);
frontend unit at **9 files, 36 passed, 0 failed**;
frontend unit at **8 files, 33 passed, 0 failed**; Playwright at **11 passed,
0 failed**; shared proxy at **8 passed, 0 failed**; Vercel adapter at **3 passed,
0 failed**; Prisma validate and generate passed; backend/frontend typechecks and
production builds passed; `npm run verify:config` passed; and `git diff --check`
passed. Frontend/Vite and Prisma generated-file steps needed narrowly scoped
filesystem permission after sandbox EPERM errors. The Playwright run used the
local installed Chromium executable, one worker, no retries, and local synthetic
fixtures. Rerun every check against the exact deployment source snapshot,
including Prisma migration status only after a separately verified hosted DB is
authorized. Report every failure or unavailable suite; do not silently skip one.
No cloud or hosted DB command belongs in the local test step.

## Manual owner actions remaining

1. Review all current dirty and untracked files and prepare an approved immutable
   source snapshot. The branch tip alone is insufficient.
2. Migration `202612290005_super_admin_mfa` has been applied only to the
   verified local disposable integration database. It remains pending on any
   hosted staging database and must be reviewed before hosted application.
3. Run the guarded MFA PostgreSQL suite with `RUN_SUPER_ADMIN_MFA_DB_TESTS=true`
   against the migrated local database. Verify concurrency, replay, expiry,
   account binding and recovery-code behavior; hosted verification remains
   outstanding.
4. Provision Aiven and its CA only when authorized; verify identity/TLS before
   migration.
5. Apply all 12 migrations to a separately verified hosted database using the
   forward-only procedure above; never point the application at the local test
   database.
6. Bootstrap the synthetic Super Admin in an interactive trusted terminal,
   enroll an authenticator, and escrow recovery codes privately.
7. Configure Render/Vercel restrictions and secrets, then verify direct-backend
   proxy authentication with synthetic data.
8. Configure Resend and authorize controlled OTP emails only after account flow
   is ready.
9. Keep customer uploads, malware scanning, payment-provider and print
   integrations off until their separate infrastructure/security work is done.

Further references: [Render Node.js version selection](https://render.com/docs/node-version),
[Render deployments](https://render.com/docs/deploys),
[Render environment variables](https://render.com/docs/environment-variables),
[Vercel Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions),
[Vercel Deployment Protection](https://vercel.com/docs/deployment-protection).
