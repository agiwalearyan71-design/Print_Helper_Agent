# Windows print agent — connectivity foundation

The separate TypeScript console application runs on Node.js 22.12+/24 and does not require a browser. This branch implements authenticated enrollment and heartbeat only. It has not been tested on a physical Windows PC/printer, and it never downloads or prints documents.

1. In the shop-owner dashboard at /shop, open Printers and register a device. Copy the randomly generated key once. Only its SHA-256 digest and short prefix are persisted.
2. On the authorized shop PC, run npm ci in the repository root. Copy apps/print-agent/.env.example to apps/print-agent/.env, fill the API origin and private key locally, and keep the file outside Git. Use HTTP only on localhost in a development test.
3. Run npm run dev:agent. Heartbeat runs every 30 seconds, and the owner page shows recent connection status when refreshed. Use Ctrl+C to stop.
4. Admin device revoke blocks the key; a suspended/expired shop cannot send heartbeats. Keep keys private and revoke a lost key.

Job leases, document retrieval, Windows spooler integration, crash recovery, retry/idempotency, real printer model validation, installer/signing and an always-on service are separate work. Do not run on a customer-production computer yet.
