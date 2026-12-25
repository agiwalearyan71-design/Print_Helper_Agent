# RN Automation V2 release readiness

## Branch workflow

Every feature gets an isolated branch with local tests and a draft pull request. The current PRs are stacked because each depends on the preceding work. Review in dependency order. With explicit owner approval only, integrate into sandbox, run a complete acceptance suite against a disposable database, then request separate approval for main. Never force-push protected branches or change live V1.

## AWS Amplify basic hosting

The root amplify.yml builds only the Vite frontend from the monorepo root and publishes apps/frontend/dist. It does not run or deploy the Express API. Use a separate approved AWS runtime for the API (decision and price approval still required), and a new V2 Neon PostgreSQL database. No Vercel deployment is configured. Nothing has been connected or provisioned.

When approved, select apps/frontend as the Amplify monorepo app root and build only the approved sandbox branch initially. The frontend may use VITE_API_BASE_URL for an approved HTTPS API address. It is public configuration, not a secret. Never put DATABASE_URL or keys in Vite variables. Set APP_ORIGIN on the API to the exact HTTPS frontend origin and configure a same-site HTTPS API domain or a reviewed same-origin proxy; SameSite=Strict cookies won't work across unrelated sites. Ensure authenticated responses are never cached. Add an SPA rewrite for /shop and /print to index.html (200), preserving API and asset paths. Validate real sign-in/logout, cookies, routing, and CORS on the approved test host before promotion.

Reference: https://docs.aws.amazon.com/amplify/latest/userguide/monorepo-configuration.html and https://docs.aws.amazon.com/amplify/latest/userguide/yml-specification-syntax.html.

## Checks and gates

The GitHub Actions workflow is manual only and uses a disposable PostgreSQL service; no cloud credentials or auto deploy. GitHub Actions must be approved before running, including checking available minutes. A workflow_dispatch file normally needs to exist on the default branch before it can be triggered, so local checks are the current source of test results. Before production: review branch protection and CI triggers, external security review, pagination, shared rate limiter and explicit proxy boundaries.

## Remaining functional work

- Product pricing and per-order immutable settings, secure document validation/upload and user-authorized storage, retention and cleanup.
- Payment verification and reconciliation (cash/UPI and Razorpay) using test-mode credentials supplied by an authorized account holder; verify webhook signatures, idempotency and exact amounts. No real payment onboarding or transactions here.
- Queue leasing, agent job authentication and authenticated document download, printing spooler integration, retries and print completion audit.
- Full shop owner features, customer preview layouts/QR poster generation, password recovery, renewal semantics, reporting and V1 migration only after review.
- Validate Windows and actual hardware locally, package and sign an installer, choose an approved backend deployment and perform AWS/Neon sandbox acceptance tests.
