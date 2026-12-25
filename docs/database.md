# PostgreSQL and Prisma

The schema is intentionally separate from the original V1 database. Use an empty, isolated development PostgreSQL database (Neon development branch or local PostgreSQL), never the original production connection string. No database has been created by this change.

1. Run `npm ci`.
2. Copy `apps/backend/.env.example` to `apps/backend/.env` and enter your approved development DATABASE_URL. For Neon, use the direct PostgreSQL connection with TLS for migrations; never commit credentials.
3. Run `npm run db:generate`, `npm run db:validate` and `npm run db:deploy` from the repository root. The migration is additive for an empty database and is not a V1 data migration. Review the SQL before running.
4. Start the API and check /api/v1/health/ready. It is 503 until the database and schema are available.

Tables cover users/roles, shops, hashed sessions, devices, print orders, file metadata, subscriptions, and activity history. Foreign keys, indexes, and check constraints enforce core invariants. Documents themselves are not stored in PostgreSQL. Object storage and retention jobs are separate pending features. No live payment integration is included.

No credentials or example real accounts in the migration. Admin bootstrap and authentication are a separate branch.
