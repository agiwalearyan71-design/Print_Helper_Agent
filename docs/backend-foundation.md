# Express API foundation

Run `npm ci` from the repository root, then `npm run dev:api` and `npm run dev` in separate terminals. Copy `apps/backend/.env.example` to `apps/backend/.env` only if customization is needed.

API: http://localhost:3001/api/v1/health/live. The Vite development server proxies /api to localhost:3001. Production requires an HTTPS APP_ORIGIN. No database or cloud resources are created.

Readiness deliberately returns 503 until persistence is connected. Admin and session endpoints reject anonymous calls. No environment variable enables admin access. UI development preview is separate and has fictional data only.

Files are grouped by configuration, middleware, routes and app entrypoint. Use `npm test`, `npm run typecheck`, `npm run build`, and `npm run format:check`.
