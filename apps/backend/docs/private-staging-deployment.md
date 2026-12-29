# Private Vercel, Render, and Aiven staging plan

> **Current launch instructions:** use
> [docs/deployment/private-staging-launch.md](../../../docs/deployment/private-staging-launch.md).
> This backend note predates the final combined migration set and production
> control-proxy token. Treat its earlier migration counts and environment list as
> historical; the linked guide is authoritative for this source snapshot.

This document describes a private staging target. No hosting resources or cloud database are created by these instructions. The tested code in this branch is not a complete customer-to-printer product.

## Repository and runtime

- Use the repository root as the Vercel and Render monorepo root. Keep the frontend and backend workspace paths intact.
- The root package allows Node.js `^22.12.0 || ^24.0.0 || >=26.0.0`; CI currently uses Node 24. Pin Node 24 in both hosting projects for repeatable builds.
- Frontend build: `npm ci`, then `npm run build -w @rn/frontend`; output directory: `apps/frontend/dist`.
- Backend build: `npm ci`, then `npm run build -w @rn/backend`; start from the repository root with `npm run start:api`.
- Render supplies `PORT`. The backend now explicitly binds `0.0.0.0` and logs only the listening port.
- Use `/api/v1/health/ready` for Render's health check. `/api/v1/health/live` only confirms the process is alive; readiness checks the configured database and expected schema.

## Vercel project and API proxy

Set Vercel's project root to the repository root and Node 24. The checked-in `vercel.json` sets install command `npm ci`, build command `npm run build:pages`, and output directory `apps/frontend/dist`. Set `VITE_API_BASE_URL` to the empty string so the browser uses same-origin `/api/v1`. Set `VITE_ADMIN_PREVIEW=false`; production code also requires `import.meta.env.DEV`, so the admin preview cannot activate in a production Vite build.

The Vercel adapter is a Node Web Handler at `api/v1/[...path].mjs`. Its catch-all filename maps the API subtree to one function while retaining the original `/api/v1/*` path for the shared checks. It calls `proxyApi` from `deployment/pages-proxy.mjs`. `API_ORIGIN` is a server-only Vercel environment variable containing only the HTTPS Render origin, with no credentials, path, query, or trailing route.

The adapter must preserve the shared proxy's rules: forward only `accept`, `content-type`, `cookie`, `origin`, and `user-agent`; reject foreign or missing mutation Origin; cap JSON request bodies at 64 KiB; return no-store responses; forward the existing host-only `Set-Cookie`; reject redirects and non-JSON upstream responses; and return 404 for `/api/v1/agent/*`. Do not configure a broad external rewrite for `/api/v1/*`: that would bypass the agent exclusion and body/origin policy. The Windows print agent calls Render directly over HTTPS and never uses Vercel.

The checked-in SPA rewrite sends unmatched routes to `/index.html`. Vercel rewrites check the filesystem first, so deployed static files and the `/api/v1/*` function keep their routes; no broad external API rewrite is configured. Local tests cover the shared proxy and Vercel adapter/config. Before enabling the project, smoke-test `/`, a nested frontend route, an API health route, an agent route, and a rejected cross-origin mutation with Vercel's local tooling.

Vercel's Hobby plan is for personal, non-commercial use. Confirm its current terms and limits before staging, and do not interpret it as commercial hosting approval.

## Render service and environment

Use the repository root as Render root. Build command: `npm ci && npm run build -w @rn/backend`. Start command: `npm run start:api`. Set health check path `/api/v1/health/ready`. Do not set `trust proxy` until the exact Render/edge proxy chain and the IP header that Render sanitizes have been verified; the current Express app intentionally uses the socket peer for `req.ip` and does not trust arbitrary `X-Forwarded-For`.

Required Render variables:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | Leave platform-provided; the app reads it (default is only for local use). |
| `DATABASE_URL` | Private Aiven PostgreSQL URL with verified TLS settings and a small Prisma pool; never put in Vite variables. |
| `APP_ORIGIN` | Exact HTTPS Vercel deployment origin used for this staging environment. |
| `SHOPKEEPER_EMAIL_DELIVERY_ENABLED` | `false` until sender identity and controlled test recipient are verified. |
| `RESEND_API_KEY` | Optional server-side secret; only configure after sender verification and email approval. |
| `EMAIL_FROM` | Optional verified sender identity used with Resend. |
| `ADMIN_NOTIFICATION_EMAIL` | Optional controlled address for registration notifications. |
| `TEST_EMAIL_RECIPIENT` | Development/test procedure only; do not set for normal staging traffic. |

There is no global agent credential variable in this backend. Device keys are issued and stored as hashes in the database. `RN_AGENT_API_URL` and `RN_AGENT_KEY` belong to the separately run Windows agent; use the Render HTTPS origin and a per-device key, never a frontend variable. The current agent only sends a heartbeat; it cannot receive or print jobs.

Production config currently checks that `APP_ORIGIN` is HTTPS but allows `DATABASE_URL` to be unset. The process then runs but `/api/v1/health/ready` returns 503. Set `DATABASE_URL` before startup and require a green readiness check before directing any tester to the service.

Render Free instances sleep after idle time, can take around a minute to wake, and have ephemeral local filesystems. Do not store customer documents on local disk and do not rely on this service for always-on access or durable background work. Its in-process email/lifecycle workers are subject to sleep and restarts.

## Aiven PostgreSQL

Keep the Prisma PostgreSQL provider. The repository has five sequential migrations: initial schema, storage quota, admin settings, email outbox, and login/OTP security. Review each SQL file against this branch before any future migration. The initial migration creates tables and constraints; the later files add schema and auth structures. No hosted migration was run for this preparation.

Create Aiven credentials only through the authorized Aiven project owner, then store a separate staging URL in Render. Prisma 6's documented PostgreSQL URL options include `connection_limit`, `sslmode`, `sslrootcert`, and `sslaccept`. Download the Aiven project CA into a Render secret file, and use TLS with certificate checking enabled (`sslmode=require`, `sslaccept=strict`, and the `sslrootcert` path to that secret file). Do not use `sslaccept=accept_invalid_certs`, do not disable TLS, and verify the actual Prisma connection against the Aiven CA before staging. Prisma 6 documentation lists `require` as its supported `sslmode`, so do not assume libpq `verify-full` is accepted by this Prisma version. If hostname verification is mandatory and cannot be demonstrated with this configuration, stop and choose a supported verified TLS driver/configuration before using Aiven.

Use a small explicit Prisma pool, initially `connection_limit=5`, and account for every running Render instance. Aiven Free has `max_connections=20`, reserves three to six connections, offers no connection pooling, and provides a 1 GB disk, 1 CPU, and 1 GB RAM. Keep the combined Render pool total safely below the remaining connection budget. Aiven Free can power off after inactivity and is not covered by its 99.99% SLA. Backups are not a substitute for a tested recovery process.

Before a reviewed migration, take/confirm a staging backup and verify the target service/database identity from the secret-safe deployment environment. Run `npm run db:status -w @rn/backend` against the staging URL for status review, then `npm run db:deploy -w @rn/backend` only as an approved deployment step. Never run automated integration tests or destructive setup against the hosted staging database; integration tests stay on the isolated local disposable `print_helper_integration_test` database.

## Authentication and trust boundaries

- Password authentication uses Argon2id (`m=19456 KiB`, `t=2`, `p=1`) with legacy scrypt verification and rehash-on-success. Password hash operations have bounded concurrency/queueing.
- Sessions are database-backed, rotate on successful authentication, are revocable, and use an HttpOnly, host-only cookie with `SameSite=Strict`; `Secure` is enabled in production. The same-origin Vercel adapter must pass that cookie unchanged.
- Browser mutations require the exact configured `APP_ORIGIN`. Do not add `Domain` to the cookie or loosen SameSite without a separately reviewed cross-site design.
- Registration/auth rate limits are database-backed in this branch. Do not set Express `trust proxy` based on arbitrary user-supplied forwarding headers. Validate real proxy attribution and limits at the hosting boundary before public exposure.
- Super Admin MFA is not implemented. This blocks commercial production and requires a separate enrollment, recovery, and frontend/backend security design.
- Error responses are intentionally generic and HTTP logs use normalized route templates and request IDs. Keep provider credentials and connection URLs out of logs and client bundles.

## Current customer-to-printer implementation boundary

This branch does not yet provide the full customer upload and print pipeline. Current customer functionality includes public shop lookup and a local browser print option. The backend has storage adapters and cleanup/quota helpers, but no integrated customer file upload/order creation flow. Verified malware scanning, isolated conversion, secure no-permanent-cloud-storage transfer, manual shopkeeper order acceptance, payment verification, single-use print authorization, queue leasing, authenticated agent download, retries, and Windows spooler printing remain to be integrated and tested in the appropriate feature worktrees. Do not claim QR-to-printer completion or test physical printing against this staging plan.

## Manual staging checklist

1. Review this branch's uncommitted changes, branch dependencies, migration SQL, and CI workflow. Keep staging isolated from local development and production credentials/data.
2. Add a Vercel project from the repository root with the commands above. Add only `VITE_API_BASE_URL` (blank) and `VITE_ADMIN_PREVIEW=false` as frontend build variables. Add the server-only `API_ORIGIN` to the function environment.
3. Run the Vercel adapter tests, then test with Vercel's local tooling before enabling the deployment. Verify deep-link fallback, cookie round-trip, Origin rejection, agent-route rejection, and no-store behavior.
4. Create a Render Web Service from the repository root with Node 24, build/start/health settings above. Add server-only environment variables, then verify readiness and logs contain no secrets.
5. Create/confirm a disposable staging-only Aiven service and separate credentials. Configure the downloaded CA secret file and verify certificate validation; size the combined Prisma pool for all instances.
6. Review migration status and backups. Apply migrations to staging only through a separately approved step. Never point `TEST_DATABASE_URL` at Aiven.
7. Run local checks: backend typecheck, backend unit tests, backend build, frontend tests/build, page-proxy tests, and `git diff --check`. Run backend PostgreSQL integration tests only against local disposable `print_helper_integration_test`.
8. Smoke-test password login/rehash, OTP with an explicitly authorized controlled mailbox (or disabled delivery), session cookie/CSRF/Origin behavior, shop isolation, registration limits, database readiness, and expected cold-start recovery.
9. Run the Windows agent only with a test shop/device key and direct Render HTTPS URL. Test only its currently implemented heartbeat; do not claim document or printing functionality.
10. Document a manual rollback: Vercel can be moved back to a previously reviewed deployment, Render can be redeployed from a known branch, and database rollback requires a reviewed recovery/restore plan. Do not assume Prisma migrations are automatically reversible.

## Commercial upgrade path

Keep Vite assets, Express routes, Prisma/PostgreSQL, and environment-based configuration portable. Before commercial use, move off the Vercel Hobby personal/non-commercial plan and sleep-prone Render Free/Aiven Free limits, select supported always-on compute and managed PostgreSQL with backups/connection pooling appropriate to load, complete Super Admin MFA and the customer-to-printer pipeline, and run capacity/security/recovery tests. Those are deployment/product gates rather than a code promise in this branch.
