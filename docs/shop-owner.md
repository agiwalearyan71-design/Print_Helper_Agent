# Shop-owner workspace

Open `/shop` rather than the platform admin root. Shopkeepers may request access with `POST /api/v1/auth/register`; accounts remain pending until a Super Admin approves them. Approved owners sign in through `/api/v1/auth/login`.

The backend derives shop identity from the session. Shop dashboard, profile, devices, subscriptions, and upgrade-request queries all use that shop ID; a client-supplied tenant ID is rejected. Profile details are read and updated at `/api/v1/shop/profile`. `GET /api/v1/public/shops/:code/qr` returns the customer page URL and generated PNG data URL for the stable shop code.

The owner dashboard retains the existing `shop`, `orders`, `devices`, `subscriptions`, and `summary` properties. Subscription history adds `pricePaise`, `features`, and `assignedAt` to `plan`, `status`, `startsAt`, and `endsAt`; `currentPlan` is the active unexpired record. `assignedAt` is the time an administrator assigned the plan, not a verified payment time. Owners can view active plans at `/api/v1/shop/subscription/plans`, create upgrade requests at `/api/v1/shop/subscription/upgrade-requests`, and list their own requests at that route with `GET`.

Suspended, expired, paused, or cancelled subscriptions block owner sessions and agent heartbeats. Order acceptance is a separate shop setting. This backend does not implement document uploads, order creation, print-pricing configuration, payment verification, counter-payment QR codes, printer job execution, or physical file cleanup; those are separate features.
