# Emerald Edition — RN Automation V2

This dependent feature branch is a visual-only increment based on the tested admin page, not a new shop-owner portal or an authentication implementation.

## Design tokens

All color values, radii and font families live in `apps/frontend/src/theme/tokens.css`; Tailwind maps semantic names to these tokens. Deep Forest (#103C35) is the sidebar; Emerald (#087D65) is the primary action; Mint (#B5E8B9) is the brand accent; Soft Mint (#F0F7F3) is the page background; white is the surface; Deep Green (#153C31) and muted green (#47665B) are text. Semantic colors distinguish success, processing, waiting and errors with text labels as well as color.

Typography: bundled Manrope Variable for headings and numbers, bundled Inter Variable for body text. No remote font CDN is required during use. Body and table text typically use 14px, titles 28px, secondary labels 12–13px. Compact metrics scale to the viewport.

## Structure

- `components/DashboardShell.tsx` — reusable responsive navigation, icon rail and header.
- `components/DataTable.tsx` — reusable metric, status, pagination, table and disabled action components.
- `theme/tokens.css` and `styles.css` — semantic variables and component styles.
- `features/admin/` — existing six admin sections; business logic remains unchanged.

Desktop sidebar is 240px, collapsible to 64px; smaller screens wrap navigation and contain wide data tables in their own scrollable region. Focus outlines and status text remain visible. Fontsource and Lucide React packages are pinned in the workspace lockfile.

## Local preview (PowerShell)

```powershell
npm.cmd ci
$env:VITE_ADMIN_PREVIEW="true"
npm.cmd run dev
```

Fictional data is available in development only. All administrative mutations are still disabled. Server session and API code are unchanged; the design branch does not implement production login, database connections, printing, payments, or AWS hosting.

## Validation

Run `npm.cmd run format:check`, `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run build`, `npx.cmd playwright install chromium`, `npm.cmd run test:e2e`, and `npm.cmd audit`.

## Approval workflow

The UI branch depends on `Features/Admin_page` because sandbox has not yet received the frontend foundation. Review the stacked PR independently; only merge it after explicit approval. The existing PR into sandbox and promotion into main separately require explicit approval.
