import { readConfig } from '../config/env.js';
import { connectDatabase } from '../db/client.js';
import { hashPassword, usernameSchema, passwordSchema } from '../features/auth/password.js';
const config = readConfig();
const db = connectDatabase(config.DATABASE_URL);
if (!db) throw new Error('DATABASE_URL must point to the approved V2 database');
try {
  const username = usernameSchema.parse(process.env.RN_ADMIN_USERNAME);
  const passwordHash = await hashPassword(passwordSchema.parse(process.env.RN_ADMIN_PASSWORD));
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1938427361)`;
    if (await tx.user.count({ where: { role: 'super_admin' } }))
      throw new Error('An administrator already exists; bootstrap is disabled');
    await tx.user.create({ data: { username, role: 'super_admin', passwordHash } });
  });
  console.info('Initial administrator created. Remove temporary password environment variable.');
} finally {
  await db.$disconnect();
}
