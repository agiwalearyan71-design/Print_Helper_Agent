# Customer upload foundation

The target branch contains a local foundation only. There is no customer upload route, no Vercel upload proxy, and no agent polling or printing path. The 64 KiB control-API proxy remains out of the document data path.

`upload-sessions.ts` resolves the QR shop code in PostgreSQL, checks that the order belongs to that shop, enforces a 25 MiB file limit, one session per order, and three active sessions per shop, stores a SHA-256 hash instead of the upload credential, expires credentials after three minutes, and atomically consumes them once. Its database integration tests require a local `print_helper_integration_test` database. They are not run by the default unit-test command.

`apps/print-agent/src/quarantine.ts` streams bytes to a private local quarantine directory, checks the actual leading signature against the filename extension, verifies the received size, computes SHA-256 during the stream, and writes a manifest with `securityStatus: pending`. ZIP-based Office files are identified only as ZIP containers until structural validation. The helper has not been wired to network routes or agent polling. Its cleanup helper is not scheduled by the running agent.

No scanner or isolated converter is configured. No code can promote a quarantined file to `passed`, make a preview, or release a printable PDF. The Office structural checks, antivirus, document conversion, preview generation, durable cross-process storage, and active-order retention remain blocked. The local agent directory is not Render storage; Windows ACLs and disk encryption still require installation policy and verification.

The repository has an R2 adapter, but no durable bucket or streaming host is selected or configured. Hosted customer uploads stay disabled until a supported host preserves request streaming and a private durable quarantine backend, scanner, and isolated conversion worker are selected and verified. No migration from the customer-upload or manual-approval worktrees was copied; those migrations do not match the canonical Stage 1 schema.
