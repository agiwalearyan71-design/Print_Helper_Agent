# Authentication

Sessions persist in PostgreSQL. Passwords are salted and hashed with scrypt. Only a SHA-256 hash of the random session token is stored. The browser receives an HttpOnly, SameSite=Strict cookie (Secure in production). Sessions expire after 12 hours, can be revoked, and check current account/shop status on every request. Mutation requests require the exact configured Origin. Production requires HTTPS.

Run the one-time bootstrap only against your reviewed V2 development database, after applying migrations. Set RN_ADMIN_USERNAME and RN_ADMIN_PASSWORD (at least 12 characters) temporarily using your local password manager or secure shell input, then run `npm run admin:bootstrap`. It refuses to create a second super administrator; there is no public bootstrap API. Remove the password environment variable immediately afterward. No default account, password, or production credentials are supplied.

The login limiter is bounded and single-instance. Before deploying multiple API instances, use a shared or edge rate limiter, configure trusted proxy boundaries and run production security review. Login and logout are available; the dashboard reports unavailable until its data is integrated. Cafe owners never receive admin data. Preview remains fictional and does not issue real cookies.

Dependency maintenance: patched Zod and pinned the Prisma CLI's deepmerge-ts and Effect transitive dependencies to audited versions via root overrides. Keep the explicit root development pins until Prisma upstream supports patched versions natively. Re-run migration, generated-client, build and integration tests when upgrading.
