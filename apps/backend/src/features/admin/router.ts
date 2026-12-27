import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { HttpError } from '../../middleware/errors.js';
import { requireAdmin } from '../auth/session.js';
import { hashPassword, passwordSchema, usernameSchema } from '../auth/password.js';
import { dashboard, effectiveStatus } from './dashboard.js';
const createSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    username: usernameSchema,
    password: passwordSchema,
  })
  .strict();
const actionSchema = z
  .object({
    action: z.enum([
      'activate',
      'suspend',
      'extend_trial',
      'pause_orders',
      'resume_orders',
      'logout_all',
    ]),
  })
  .strict();
const deviceSchema = z.object({ action: z.enum(['revoke', 'reactivate']) }).strict();
const idSchema = z.uuid();
const day = 86400000;
function identifier(value: unknown) {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw new HttpError(400, 'INVALID_ID', 'Invalid identifier');
  return parsed.data;
}
function input<T>(schema: z.ZodType<T>, value: unknown) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid request');
  return parsed.data;
}
export function adminRouter(db?: PrismaClient) {
  const router = Router();
  router.get('/dashboard', async (req, res) => {
    await requireAdmin(db, req);
    res.json(await dashboard(db!));
  });
  router.post('/shops', async (req, res) => {
    const actor = await requireAdmin(db, req),
      data = input(createSchema, req.body);
    const passwordHash = await hashPassword(data.password);
    try {
      const result = await db!.$transaction(async (tx) => {
        const s = await tx.shop.create({
          data: {
            name: data.name,
            code: 'CAFE-' + randomBytes(8).toString('hex').toUpperCase(),
            trialEndsAt: new Date(Date.now() + 10 * day),
          },
        });
        await tx.user.create({
          data: { username: data.username, passwordHash, role: 'cafe_owner', shopId: s.id },
        });
        await tx.activityLog.create({
          data: { actorId: actor.id, action: 'shop_created', details: s.code, ip: req.ip ?? '' },
        });
        return { id: s.id, code: s.code };
      });
      res.status(201).json(result);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new HttpError(409, 'CONFLICT', 'Shop code or username is already in use');
      throw error;
    }
  });
  router.post('/shops/:id/action', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id),
      { action } = input(actionSchema, req.body);
    await db!.$transaction(async (tx) => {
      // Serialize updates to this shop, including concurrent trial extensions.
      await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${id} FOR UPDATE`;
      const shop = await tx.shop.findUnique({ where: { id } });
      if (!shop) throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
      const now = new Date();
      const state = effectiveStatus(shop, now);
      if (action === 'activate')
        await tx.shop.update({ where: { id }, data: { status: 'active' } });
      if (action === 'suspend')
        await tx.shop.update({ where: { id }, data: { status: 'suspended', accepting: false } });
      if (action === 'extend_trial') {
        if (!['trial', 'expired'].includes(state))
          throw new HttpError(
            409,
            'INVALID_STATE',
            'Only trial or expired shops can extend trials',
          );
        await tx.shop.update({
          where: { id },
          data: {
            status: 'trial',
            trialEndsAt: new Date(Math.max(now.getTime(), shop.trialEndsAt.getTime()) + 10 * day),
          },
        });
      }
      if (action === 'pause_orders' || action === 'resume_orders') {
        if (!['trial', 'active'].includes(state))
          throw new HttpError(409, 'INVALID_STATE', 'Shop is inactive');
        await tx.shop.update({ where: { id }, data: { accepting: action === 'resume_orders' } });
      }
      if (action === 'logout_all' || action === 'suspend')
        await tx.session.updateMany({
          where: { user: { shopId: id }, revokedAt: null },
          data: { revokedAt: now },
        });
      await tx.activityLog.create({
        data: { actorId: actor.id, action, details: shop.code, ip: req.ip ?? '' },
      });
    });
    res.sendStatus(204);
  });
  router.post('/sessions/:id/revoke', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id);
    await db!.$transaction(async (tx) => {
      const result = await tx.session.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!result.count) throw new HttpError(404, 'NOT_FOUND', 'Active session not found');
      await tx.activityLog.create({
        data: { actorId: actor.id, action: 'session_revoked', details: id, ip: req.ip ?? '' },
      });
    });
    res.sendStatus(204);
  });
  router.post('/devices/:id/action', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id),
      { action } = input(deviceSchema, req.body);
    await db!.$transaction(async (tx) => {
      const result = await tx.device.updateMany({
        where: { id },
        data: { status: action === 'revoke' ? 'revoked' : 'active' },
      });
      if (!result.count) throw new HttpError(404, 'NOT_FOUND', 'Device not found');
      await tx.activityLog.create({
        data: { actorId: actor.id, action: 'device_' + action, details: id, ip: req.ip ?? '' },
      });
    });
    res.sendStatus(204);
  });
  return router;
}
