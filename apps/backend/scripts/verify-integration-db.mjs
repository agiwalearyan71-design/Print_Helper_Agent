import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { PrismaClient } from '@prisma/client';

const env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
const raw = env.TEST_DATABASE_URL;
if (!raw) throw new Error('TEST_DATABASE_URL is missing from apps/backend/.env');

const url = new URL(raw);
const allowedParameters = new Set(['schema']);
const actual = {
  protocol: url.protocol,
  host: url.hostname.toLowerCase(),
  port: url.port || '5432',
  database: decodeURIComponent(url.pathname.slice(1)),
  username: decodeURIComponent(url.username),
};
if (
  !['postgres:', 'postgresql:'].includes(actual.protocol) ||
  actual.host !== '127.0.0.1' ||
  actual.port !== '5432' ||
  actual.database !== 'print_helper_integration_test' ||
  actual.username !== 'print_helper_local' ||
  [...url.searchParams.keys()].some((key) => !allowedParameters.has(key)) ||
  (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')
) {
  console.log(JSON.stringify({ configuredTarget: actual, queryParameterNames: [...url.searchParams.keys()] }));
  throw new Error('TEST_DATABASE_URL does not match the authorized local integration target or has unapproved parameters');
}

process.env.DATABASE_URL = raw;
const client = new PrismaClient();
try {
  const identity = (await client.$queryRawUnsafe('SELECT current_database() AS database, current_user AS connected_user'))[0];
  const ownership = (await client.$queryRawUnsafe('SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database()'))[0];
  const schemas = await client.$queryRawUnsafe("SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'pg_toast') ORDER BY schema_name");
  const tables = await client.$queryRawUnsafe("SELECT schemaname, tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY schemaname, tablename");
  const migrationTable = tables.some((row) => row.tablename === '_prisma_migrations');
  const migrations = migrationTable
    ? await client.$queryRawUnsafe('SELECT migration_name, finished_at, rolled_back_at, logs FROM "_prisma_migrations" ORDER BY started_at')
    : [];
  const expectedTables = new Set(['ActivityLog','AuthAuditEvent','AuthRateLimit','Device','EmailNotification','LoginChallenge','OrderPriceSnapshot','PaymentAttempt','PaymentProviderEvent','PrintAuthorization','PrintFile','PrintJob','PrintOrder','RegistrationRequest','Session','Shop','ShopPaymentPolicy','ShopPricingRule','ShopPricingSettings','ShopProfile','StorageQuota','Subscription','SubscriptionPlan','UpgradeRequest','UploadSession','User','SuperAdminMfaEnrollment','SuperAdminRecoveryCode','SuperAdminMfaChallenge','SuperAdminMfaAuditEvent','_prisma_migrations']);
  const unexpectedTables = tables.filter((row) => !expectedTables.has(row.tablename));
  const rowCounts = {};
  for (const { tablename } of tables) rowCounts[tablename] = Number((await client.$queryRawUnsafe(`SELECT count(*) AS count FROM \"public\".\"${tablename}\"`))[0].count);
  if (identity.database !== actual.database || identity.connected_user !== actual.username || ownership.owner !== actual.username || unexpectedTables.length || migrations.some((row) => !row.finished_at && !row.rolled_back_at)) {
    console.log(JSON.stringify({ target: actual, identity, ownership, schemas, tables: tables.map(({ schemaname, tablename }) => ({ schemaname, tablename })), rowCounts, migrations: migrations.map(({ migration_name, finished_at, rolled_back_at }) => ({ migration_name, finished: Boolean(finished_at), rolledBack: Boolean(rolled_back_at) })) }));
    throw new Error('Database identity, ownership, unexpected tables, or incomplete migration history failed verification');
  }
  console.log(JSON.stringify({ target: actual, identity, ownership, schemas, rowCounts, migrations: migrations.map(({ migration_name, finished_at, rolled_back_at }) => ({ migration_name, finished: Boolean(finished_at), rolledBack: Boolean(rolled_back_at) })), disposable: true }));
} finally {
  await client.$disconnect();
}
