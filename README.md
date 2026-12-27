# RN Automation V2 — Print Helper Agent

Modular React + TypeScript + Vite frontend, Express + TypeScript API, PostgreSQL/Prisma persistence, and separate Node.js print-agent workspace.

## Layout

- `apps/frontend/src/features/`: admin, authentication, shop owner, customer PDF preparation
- `apps/backend/src/features/`: auth, admin, shop, public shop lookup, agent heartbeat
- `apps/backend/prisma/`: schema and versioned migrations
- `apps/print-agent/src/`: separate device connectivity console
- `docs/`: implementation notes and API contract
- `.github/workflows/verify.yml`: manual test workflow (no automatic deploy)
- `functions/`: Cloudflare Pages same-origin JSON API proxy
- `deployment/`: deployment helpers and local proxy tests

## Local setup

Use Node.js 24 LTS and npm. Run `npm ci` from the repository root. See [database setup](docs/database.md) and [secure admin bootstrap](docs/authentication.md) before using real sign-in. Use a fresh V2 development database, never V1 production.

In separate terminals: `npm run dev:api` for Express on port 3001 and `npm run dev` for Vite on port 5173. Admin: `http://localhost:5173/`; owner: `http://localhost:5173/shop`. Customers: `/print?shop=CAFE-...`. For UI-only fictional admin preview set `VITE_ADMIN_PREVIEW=true` before starting Vite; mutations are disabled in preview. Remove that variable or set false for real login.

Run `npm run format:check`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e` and `npm audit`. Set TEST_DATABASE_URL to an isolated PostgreSQL database ending in \_test and migrate it to include database integration tests. Without it those integration tests are skipped.

## Deployment and production status

[Release readiness and Cloudflare Pages](docs/release-readiness.md) · [OpenAPI contract](docs/openapi.json) · [Windows agent connectivity](docs/windows-agent.md).

This is a staged development foundation, not a production printing service. A private [R2 storage adapter and upload policy](docs/r2-storage.md) is available for later integration. Live customer uploads, pricing, payments, cleanup, full printer job execution and installer are not implemented. Cloudflare Pages and Render are proposed only; no cloud service is provisioned by committing configuration. All merges, workflow runs with potential charges and deployments require owner approval. No direct commits to sandbox or main.
