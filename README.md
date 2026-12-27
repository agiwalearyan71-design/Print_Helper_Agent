# Print_Helper_Agent

Help Print Cafes to automate flow without major interaction

RN Automation V2 is being rebuilt one feature branch at a time. This branch contains the first React + TypeScript + Vite + Tailwind admin dashboard increment.

- Frontend: `apps/frontend/`
- Admin feature: `apps/frontend/src/features/admin/`
- Shared UI: `apps/frontend/src/components/`
- API client: `apps/frontend/src/services/`
- Tests: next to frontend features (Vitest), plus `apps/frontend/tests/` (Playwright)
- [Admin feature scope, API contract, and setup instructions](docs/admin-page.md)

Requires Node.js 22.12+ (or Node.js 24 LTS) and npm. From the root, run `npm ci`, then set `VITE_ADMIN_PREVIEW=true` in your local environment and run `npm run dev` for fictional sample data. Do not use this preview for production; live admin operations require the future authorized backend.

Every change goes to a new feature branch. Merge into `sandbox` and `main` only after explicit owner approval.
