# Admin Settings API

All routes are under `/api/v1`. Mutations require the configured `Origin` and a session cookie. Admin routes require a `super_admin` session. Shop-owner routes derive `shopId` from that session; clients must not send a tenant ID.

## Registration and authentication

- `POST /auth/register` accepts `{ shopName, username, email, password, contactPhone, address }`, creates a pending request, and returns `202 { id, status, createdAt }`.
- `POST /auth/login` accepts `{ username, password }`; successful login sets an HttpOnly session cookie and returns `{ username, role }`.
- `GET /auth/session` returns `{ username, role }`; `POST /auth/logout` revokes the current session and returns `204`.
- `GET /admin/registrations?status=pending|approved|rejected|all` lists requests without password hashes.
- `POST /admin/registrations/:id/approve` returns `201 { id, code }`. `POST /admin/registrations/:id/reject` accepts `{ reviewNote? }` and returns `204`.

Approval atomically creates a ten-day trial shop, its owner, and its profile. A reviewed request cannot be reviewed again. The original registration password hash is retired after review.

## Shop profiles and public identity

- `GET /shop/profile` returns `{ shopName, shopId, contactEmail, contactPhone, address, updatedAt }`.
- `PATCH /shop/profile` accepts any non-empty subset of `{ shopName, contactEmail, contactPhone, address }` and returns the same profile shape.
- `GET /public/shops/:code` returns `{ name, code, accepting }` for an available shop.
- `GET /public/shops/:code/qr` returns `{ shopCode, qrPayload, qrDataUrl }`; `qrPayload` points to the customer `/print?shop=...` page and `qrDataUrl` is a generated PNG data URL.

Payment QR payloads and payment verification are not part of this API.

## Plans and subscriptions

- `GET /admin/plans` lists plans. `POST /admin/plans` accepts `{ code, name, pricePaise, durationDays, description?, features?, active? }`. `PATCH /admin/plans/:id` accepts a non-empty subset.
- `GET /shop/subscription/plans` lists active plans for the authenticated shop owner.
- `POST /admin/shops/:id/subscription` accepts `{ planId }`, assigns the plan, and returns the subscription record.
- `POST /admin/subscriptions/:id/action` accepts `{ action: "pause" | "reactivate" | "cancel" }` and returns `204`.
- `GET /admin/upgrade-requests?status=pending|approved|rejected|all` lists requests.
- `POST /shop/subscription/upgrade-requests` accepts `{ planId, note? }` and returns `202`.
- `GET /shop/subscription/upgrade-requests` lists only the authenticated shop's requests.
- `POST /admin/upgrade-requests/:id/action` accepts `{ action: "approve" | "reject", note? }` and returns `204`.

The shop dashboard returns subscription `plan`, `status`, `pricePaise`, feature snapshot, `assignedAt`, `startsAt`, and `endsAt`, plus `currentPlan`. `assignedAt` records Super Admin plan assignment; it does not claim that a payment succeeded. Plan assignment and upgrade approval are administrative activation paths, not payment verification.

Account suspension/reactivation and subscription review notifications use Resend when `RESEND_API_KEY` and `EMAIL_FROM` are configured. `ADMIN_NOTIFICATION_EMAIL` enables new registration alerts. Delivery is best effort and asynchronous; an API success response does not confirm email delivery.

## Existing boundaries

The dashboard currently limits several lists. This backend does not create print orders, calculate print prices, settle payments, store uploaded documents, or dispatch print jobs. Those belong to dedicated features. Subscription expiry is enforced during login, session access, public shop lookup, and agent heartbeat; no production migration is run by this implementation.
