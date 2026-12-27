# Shopkeeper email OTP authentication

Shopkeepers must pass password and email OTP verification for each new login. The challenge is restricted to the authentication endpoints and does not create a session cookie. Existing sessions remain valid until revoked, expired, or the shop becomes inactive. Super Admin login stays separate and does not use shopkeeper email OTP.

## API

All routes below are under `/api/v1/auth`. Mutating requests require the configured frontend `Origin`. Responses use `Cache-Control: no-store`.

### Start login

`POST /login`

```json
{ "username": "shopkeeper-or-email", "password": "correct horse battery staple" }
```

For a shopkeeper, success returns `202 Accepted` and no session cookie:

```json
{ "challengeId": "opaque-random-challenge-value", "expiresInSeconds": 300, "resendAfterSeconds": 30 }
```

Super Admin login remains on its separate existing path and returns the existing `200` session response.

### Verify OTP

`POST /login/verify`

```json
{ "challengeId": "opaque-random-challenge-value", "code": "042891" }
```

Success returns `200`, `{ "username": "shopkeeper", "role": "cafe_owner" }`, and sets the `rn_session` cookie as HttpOnly, SameSite=Strict, and Secure in production. Wrong, expired, consumed, locked, or invalid challenges return a `401` or `429` error and never create a session.

### Resend OTP

`POST /login/resend`

```json
{ "challengeId": "opaque-random-challenge-value" }
```

Success returns `200` with `{ "expiresInSeconds": 300, "resendAfterSeconds": 30 }`. Resend is unavailable during the cooldown and after five sends in a UTC day.

### Challenge status

`GET /login/challenge/:challengeId`

Example response:

```json
{ "status": "pending", "expiresInSeconds": 241, "resendAfterSeconds": 12 }
```

Status may be `pending`, `expired`, `locked`, `consumed`, or `invalidated`. The challenge value is a restricted bearer credential; keep it in memory and do not log it or put it in analytics.

### Logout and revocation

`POST /logout` revokes the current session and clears its cookie (`204 No Content`). A Super Admin can revoke another session through the existing `POST /admin/sessions/:id/revoke` endpoint. There is no recovery endpoint that bypasses OTP.

## Limits and recovery

Codes expire after five minutes, allow at most five incorrect attempts, and are single-use. Resend cooldown is 30 seconds, with ten code sends per account and 30 per IP per UTC day. Password login is limited to eight attempts per account and 30 per IP in 15 minutes. OTP verification is limited to 60 requests per IP in 15 minutes and resend to 30 per IP in 15 minutes. Rate-limit keys are HMACed before persistence.

Account recovery requires a support process that verifies the shopkeeper’s identity and registered mailbox; support must not issue a password-only session or bypass email OTP. Any future password, email, or recovery-setting change must require a fresh authenticated session and fresh OTP verification.

## Provider setup

Set `RESEND_API_KEY` and `EMAIL_FROM`. A verified custom sending domain is required before sending OTP to arbitrary shopkeepers. The `resend.dev` testing sender is not suitable for production shopkeeper delivery. A Resend quota response produces a clear retry-later response; provider failures never create a session.

Tests mock Resend and do not send external email.
