# Admin Page — feature scope

Branch: `Features/Admin_page`. This is a frontend-only first increment because the repository has no existing app or authentication service. The old admin.html was reviewed read-only. This implementation preserves the six screen categories, summary metrics, shop search/status/paging, activity paging, and the labels for administrative controls. It does **not** implement live mutations, password generation/recovery, login/logout, device commands, subscription management, storage cleanup or backend authorization. Disabled controls cannot trigger a request.

## Local run (Windows PowerShell)

From the repository root, use Node.js 22.12+ or Node.js 24 LTS:

```powershell
npm ci
$env:VITE_ADMIN_PREVIEW="true"
npm run dev
```

Open the localhost URL printed by Vite. The development preview contains fictional sample data only. To check the normal access gate, stop Vite, then run:

```powershell
Remove-Item Env:VITE_ADMIN_PREVIEW -ErrorAction SilentlyContinue
npm run dev
```

The app will deny access or show service unavailable until a new API is running. Production builds exclude the development fixture path. Do not configure the old production API as a V2 backend.

## API contract (proposed, not implemented)

- GET /api/v1/auth/session -> {username: string, role: "super_admin"} for a valid active administrator session. 401 for unauthenticated, 403 for unauthorized.
- GET /api/v1/admin/dashboard -> DashboardData from apps/frontend/src/features/admin/types.ts. The server must independently authenticate the session and enforce super_admin on every request, including all future mutation endpoints. Responses must be private/no-store. Return only authorized data and no passwords, full device tokens or session tokens.
- Use secure HttpOnly SameSite session cookies; validate exact trusted origins (no wildcard credentialed CORS); use CSRF protection on mutations; never store secrets in VITE\_\* values. Authentication UI and backend are separate features and still need implementation and server-side verification. Client-side checks alone are not authorization.

## Checks

```
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Review the results before approving a merge. No production resources or deployment are configured. GitHub Actions and Amplify configuration are deferred to a separate branch with cost approval if needed.

## Branch rules

Develop each change in a separate branch from sandbox. Submit a PR targeting sandbox. Explicit owner approval is required before merging into sandbox and before merging sandbox into main. Never push directly to either branch.
