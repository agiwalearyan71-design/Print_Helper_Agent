# RN Automation V2 release readiness

## Branch workflow

Every feature gets an isolated branch with local tests and a draft pull request. The current PRs are stacked because each depends on the preceding work. Review in dependency order. With explicit owner approval only, integrate into sandbox, run a complete acceptance suite against a disposable database, then request separate approval for main. Never force-push protected branches or change live V1.

## Cloudflare Pages frontend + Render API (development proposal)

AWS's free account plan expires after six months or when credits run out. Cloudflare Pages serves static assets without a per-request fee; Functions share the Workers Free request allowance. Retain Express and Neon. Render Free is suitable for testing, but sleeps after idle time and may take roughly a minute to wake. It is not an always-on production service. No cloud account, paid feature, deployment, or background keep-alive is enabled by this change.

For a manually approved sandbox deployment:

- Pages project root: repository root; Node version 24; build command `npm ci && npm run build:pages`; output `apps/frontend/dist`. Disable auto deployment until reviewed. Leave `VITE_API_BASE_URL` blank and `VITE_ADMIN_PREVIEW=false`.
- Pages Function server-only variable `API_ORIGIN`: exact HTTPS Render API origin, without path. The narrow /api/v1/\* proxy forwards JSON requests and host-only session cookies same-origin, rejects cross-origin mutations and redirects, caps request bodies at 64 KiB, never caches, and does not proxy device-agent requests. Static files and SPA routes bypass Functions. Do not cache customer documents.
- Render web service (manual deployment, Free development instance): root repository; build `npm ci && npm run build -w @rn/backend`; start `npm run start:api`; health path `/api/v1/health/live`. Set NODE_ENV=production, APP_ORIGIN to exact HTTPS Pages sandbox origin and DATABASE_URL to isolated V2 development DB, never V1. Run the migrations separately after approval. Render's PORT is supplied by the platform. No secret in Vite variables.
- Agent runs separately with the approved API origin. Test real sessions, login throttling, proxy client-IP boundaries, shop lookup, SPA deep links and service warm-up. The existing backend uses the connection IP and a single-process rate limiter; proxy deployment needs a reviewed trusted IP boundary and persistent limit before public launch.

Direct browser-to-private R2 uploads are planned separately. The API proxy intentionally does not relay document bytes. Use a separate R2 subscription only after cost approval; use Standard storage, quota checks, short-lived signed URLs and cleanup. No live upload is enabled yet.

References: https://developers.cloudflare.com/pages/functions/routing/, https://developers.cloudflare.com/pages/configuration/build-configuration/, https://render.com/docs/free, https://developers.cloudflare.com/r2/pricing/.

## Checks and gates

The GitHub Actions workflow is manual only and uses a disposable PostgreSQL service; no cloud credentials or auto deploy. GitHub Actions must be approved before running, including checking available minutes. A workflow_dispatch file normally needs to exist on the default branch before it can be triggered, so local checks are the current source of test results. Before production: review branch protection and CI triggers, external security review, pagination, shared rate limiter and explicit proxy boundaries.

## Remaining functional work

- Product pricing and per-order immutable settings, secure document validation/upload and user-authorized storage, retention and cleanup.
- Payment verification and reconciliation (cash/UPI and Razorpay) using test-mode credentials supplied by an authorized account holder; verify webhook signatures, idempotency and exact amounts. No real payment onboarding or transactions here.
- Queue leasing, agent job authentication and authenticated document download, printing spooler integration, retries and print completion audit.
- Full shop owner features, customer preview layouts/QR poster generation, password recovery, renewal semantics, reporting and V1 migration only after review.
- Validate Windows and actual hardware locally, package and sign an installer, choose an approved backend deployment and perform Cloudflare/Render/Neon sandbox acceptance tests.
