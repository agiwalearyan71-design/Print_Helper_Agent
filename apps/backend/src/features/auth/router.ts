import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { verifyPassword } from './password.js';
import { newSession, requireSession, revokeSession } from './session.js';
import { challengeStatus, createLoginChallenge, loginRateLimits, loginUserRateLimit, otpIpRateLimit, resendLoginCode, verifyLoginCode } from './email-otp.js';
import { registrationRouter } from './registration.js';
import { effectiveStatus } from '../admin/dashboard.js';
const loginSchema = z
  .object({ username: z.string().trim().min(3).max(254), password: z.string().min(1).max(128) })
  .strict();
const challengeSchema = z.object({ challengeId: z.string().min(32).max(100) }).strict();
const verifySchema = challengeSchema.extend({ code: z.string().length(6) }).strict();
export function authRouter(config: Config, db?: PrismaClient) {
  const router = Router();
  router.use(registrationRouter(config, db));
  router.post('/login', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid username or password');
    const { username, password } = parsed.data;
    const identifier = username.toLowerCase();
    await loginRateLimits(db, config, identifier, req.ip ?? 'unknown');
    const user = await db.user.findFirst({ where: { OR: [{ username: identifier }, { email: identifier }] }, include: { shop: true } });
    if (user) await loginUserRateLimit(db, config, user.id);
    const valid = await verifyPassword(password, user?.passwordHash);
    if (!valid || !user?.enabled) {
      await db.authAuditEvent.create({ data: { userId: user?.id ?? null, action: 'login_password_failed', ip: (req.ip ?? 'unknown').slice(0, 100) } });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }
    if (user.role === 'super_admin') {
      await newSession(db, user.id, req, res, config);
      res.json({ username: user.username, role: user.role });
      return;
    }
    const challenge = await createLoginChallenge(db, config, user, req.ip ?? 'unknown');
    res.status(202).json(challenge);
  });
  router.post('/login/verify', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid challenge or code');
    await otpIpRateLimit(db, config, 'verify', req.ip ?? 'unknown');
    const userId = await verifyLoginCode(db, config, parsed.data.challengeId, parsed.data.code, req.ip ?? 'unknown');
    const user = await db.user.findUnique({ where: { id: userId }, include: { shop: true } });
    if (!user?.enabled || user.role !== 'cafe_owner' || !user.shop || !['active', 'trial'].includes(effectiveStatus(user.shop, new Date())))
      throw new HttpError(403, 'SHOP_INACTIVE', 'Shop access unavailable.');
    await newSession(db, user.id, req, res, config);
    res.json({ username: user.username, role: user.role });
  });
  router.post('/login/resend', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = challengeSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid login challenge');
    await otpIpRateLimit(db, config, 'resend', req.ip ?? 'unknown');
    res.json(await resendLoginCode(db, config, parsed.data.challengeId, req.ip ?? 'unknown'));
  });
  router.get('/login/challenge/:challengeId', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = challengeSchema.safeParse(req.params);
    if (!parsed.success) throw new HttpError(404, 'CHALLENGE_NOT_FOUND', 'Login challenge not found.');
    await otpIpRateLimit(db, config, 'verify', req.ip ?? 'unknown');
    res.json(await challengeStatus(db, config, parsed.data.challengeId));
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
