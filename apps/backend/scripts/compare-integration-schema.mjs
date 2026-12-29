import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

const raw = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')).TEST_DATABASE_URL;
if (!raw) throw new Error('TEST_DATABASE_URL is missing');
const u = new URL(raw);
if (u.protocol !== 'postgresql:' || u.hostname !== '127.0.0.1' || (u.port || '5432') !== '5432' || u.pathname !== '/print_helper_integration_test' || decodeURIComponent(u.username) !== 'print_helper_local' || [...u.searchParams.keys()].some((k) => k !== 'schema') || (u.searchParams.has('schema') && u.searchParams.get('schema') !== 'public')) throw new Error('Schema comparison target is not the authorized local integration database');
const prisma = fileURLToPath(new URL('../../../node_modules/prisma/build/index.js', import.meta.url));
const args = [prisma, 'migrate', 'diff', '--from-url', raw, '--to-schema-datamodel', 'prisma/schema.prisma', '--script', '--exit-code'];
const result = spawnSync(process.execPath, args, { cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, DATABASE_URL: raw, TEST_DATABASE_URL: raw }, encoding: 'utf8' });
if (result.error) throw result.error;
if (result.stdout?.trim()) {
  console.log('Schema drift SQL detected (not executed):');
  console.log(result.stdout);
} else if (result.status === 0) console.log('Database schema matches schema.prisma.');
if (result.stderr) console.error(result.stderr.replaceAll(raw, '[redacted database URL]'));
process.exitCode = result.status ?? 1;
