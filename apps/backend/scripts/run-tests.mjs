import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

const backendRoot = fileURLToPath(new URL('..', import.meta.url));
let fileEnv = {};
try {
  fileEnv = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const testDatabaseUrl = process.env.TEST_DATABASE_URL || fileEnv.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('Backend tests require TEST_DATABASE_URL in apps/backend/.env or the process environment.');
}

let parsedUrl;
try {
  parsedUrl = new URL(testDatabaseUrl);
} catch {
  throw new Error('Backend tests require a valid local print_helper_integration_test PostgreSQL URL.');
}

const database = decodeURIComponent(parsedUrl.pathname.replace(/^\//, ''));
const username = decodeURIComponent(parsedUrl.username);
const host = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
if (
  !['postgres:', 'postgresql:'].includes(parsedUrl.protocol) ||
  database !== 'print_helper_integration_test' ||
  username !== 'print_helper_local' ||
  !['localhost', '127.0.0.1', '::1'].includes(host)
) {
  throw new Error('Backend tests may only use the local print_helper_integration_test database.');
}

const testEnv = {
  ...process.env,
  DATABASE_URL: testDatabaseUrl,
  TEST_DATABASE_URL: testDatabaseUrl,
};
const vitestCli = fileURLToPath(new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url));
const result = spawnSync(process.execPath, [vitestCli, 'run', ...process.argv.slice(2)], {
  cwd: backendRoot,
  env: testEnv,
  stdio: 'inherit',
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
