import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

const raw = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')).TEST_DATABASE_URL;
if (!raw) throw new Error('TEST_DATABASE_URL is missing');
const url = new URL(raw);
if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || (url.port || '5432') !== '5432' || url.pathname !== '/print_helper_integration_test' || decodeURIComponent(url.username) !== 'print_helper_local' || [...url.searchParams.keys()].some((key) => key !== 'schema') || (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')) {
  throw new Error('Migration target is not the verified local integration database');
}
const prismaCli = fileURLToPath(new URL('../../../node_modules/prisma/build/index.js', import.meta.url));
const prismaArgs = process.argv.slice(2);
if (!prismaArgs.length) prismaArgs.push('migrate', 'deploy');
const result = spawnSync(process.execPath, [prismaCli, ...prismaArgs, '--schema', 'prisma/schema.prisma'], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  env: { ...process.env, DATABASE_URL: raw, TEST_DATABASE_URL: raw },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
