import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { PrismaClient } from '@prisma/client';
import { readConfig } from '../config/env.js';
import { createPrismaSuperAdminMfaService } from '../features/super-admin-mfa/prisma-repository.js';

if (!stdin.isTTY || !stdout.isTTY)
  throw new Error('MFA bootstrap requires a trusted interactive operator terminal.');
if (process.env.MFA_BOOTSTRAP_AUTHORIZED !== 'true')
  throw new Error('Set MFA_BOOTSTRAP_AUTHORIZED=true for this one-off operator process.');

const username = process.env.RN_ADMIN_USERNAME?.trim().toLowerCase();
if (!username) throw new Error('RN_ADMIN_USERNAME must identify the existing Super Admin.');
const config = readConfig();
if (!config.SUPER_ADMIN_MFA_ENABLED)
  throw new Error('SUPER_ADMIN_MFA_ENABLED must be true for the one-off enrollment process.');
if (!config.DATABASE_URL) throw new Error('DATABASE_URL must target the intended staging database.');

const db = new PrismaClient({ datasourceUrl: config.DATABASE_URL, log: ['error'] });
const prompt = createInterface({ input: stdin, output: stdout });
try {
  const user = await db.user.findFirst({ where: { username, role: 'super_admin', enabled: true }, select: { id: true, username: true } });
  if (!user) throw new Error('No enabled Super Admin with that username exists. Provision the account through the separate approved bootstrap procedure first.');
  const mfa = createPrismaSuperAdminMfaService(db, config);
  const started = await mfa.beginEnrollment({ userId: user.id, accountName: user.username, ip: 'trusted-local-bootstrap', authorizedByBootstrap: true });
  stdout.write('\nScan this one-time enrollment URI using the intended authenticator, then enter its current code. Keep the following only in the trusted operator terminal:\n\n');
  stdout.write(started.otpauthUri + '\n\n');
  const code = (await prompt.question('Six-digit authenticator code: ')).trim();
  const result = await mfa.confirmEnrollment({ userId: user.id, code, ip: 'trusted-local-bootstrap' });
  stdout.write('\nMFA enrolled. Save these recovery codes in an approved private secret store. They will not be shown again:\n\n');
  for (const recoveryCode of result.recoveryCodes) stdout.write(recoveryCode + '\n');
  stdout.write('\nClose this terminal and remove the one-off authorization and MFA keyring values from the bootstrap process environment.\n');
} finally {
  prompt.close();
  await db.$disconnect();
}
