import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { usernameSchema, verifyPassword } from './password.js';
import { newSession, requireSession, revokeSession } from './session.js';
import { createLoginLimiter } from './rate-limit.js';
import { registrationRouter } from './registration.js';
import { effectiveStatus } from '../admin/dashboard.js';
const loginSchema = z
  .object({ username: usernameSchema, password: z.string().min(1).max(128) })
  .strict();
export function authRouter(config: Config, db?: PrismaClient) {
  const router = Router();
  router.use(registrationRouter(config, db));
  const limit = createLoginLimiter();
  router.post('/login', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid username or password');
    const { username, password } = parsed.data;
    limit(req.ip ?? 'unknown', username);
    const user = await db.user.findUnique({ where: { username }, include: { shop: true } });
    const valid = await verifyPassword(password, user?.passwordHash);
    if (
      !valid ||
      !user?.enabled ||
      (user.role === 'cafe_owner' &&
        (!user.shop || !['active', 'trial'].includes(effectiveStatus(user.shop, new Date()))))
    )
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    await newSession(db, user.id, req, res, config);
    res.json({ username: user.username, role: user.role });
  });
  router.get('/session', async (req, res) => {
    const user = await requireSession(db, req);
    res.json({ username: user.username, role: user.role });
  });
  router.post('/logout', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    await revokeSession(db, req, res, config);
    res.sendStatus(204);
  });
  return router;
}
