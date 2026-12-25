import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { requireSession } from '../auth/session.js';
import { HttpError } from '../../middleware/errors.js';
export function shopRouter(db?: PrismaClient) {
  const router = Router();
  async function owner(req: Parameters<typeof requireSession>[1]) {
    const u = await requireSession(db, req);
    if (u.role !== 'cafe_owner' || !u.shopId)
      throw new HttpError(403, 'FORBIDDEN', 'Shop owner access required');
    return { ...u, shopId: u.shopId };
  }
  router.get('/dashboard', async (req, res) => {
    const u = await owner(req);
    const result = await db!.$transaction(
      async (tx) => {
        const shop = await tx.shop.findUniqueOrThrow({
          where: { id: u.shopId },
          select: { name: true, code: true, status: true, trialEndsAt: true, accepting: true },
        });
        if (
          !['active', 'trial'].includes(shop.status) ||
          (shop.status === 'trial' && shop.trialEndsAt <= new Date())
        )
          throw new HttpError(403, 'SHOP_INACTIVE', 'Shop access unavailable');
        const [orders, devices, subscriptions, count, paid] = await Promise.all([
          tx.printOrder.findMany({
            where: { shopId: u.shopId },
            orderBy: { createdAt: 'desc' },
            take: 200,
            select: { id: true, status: true, amountPaise: true, paidAt: true, createdAt: true },
          }),
          tx.device.findMany({
            where: { shopId: u.shopId },
            orderBy: { createdAt: 'desc' },
            take: 200,
            select: { id: true, name: true, status: true, lastSeen: true },
          }),
          tx.subscription.findMany({
            where: { shopId: u.shopId },
            orderBy: { startsAt: 'desc' },
            take: 50,
            select: { id: true, plan: true, status: true, startsAt: true, endsAt: true },
          }),
          tx.printOrder.count({ where: { shopId: u.shopId } }),
          tx.printOrder.aggregate({
            where: { shopId: u.shopId, paidAt: { not: null } },
            _sum: { amountPaise: true },
          }),
        ]);
        return {
          shop,
          orders,
          devices,
          subscriptions,
          summary: { orders: count, paidRevenuePaise: paid._sum.amountPaise ?? 0 },
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
    res.json(result);
  });
  router.post('/accepting', async (req, res) => {
    const u = await owner(req);
    const value = z.object({ accepting: z.boolean() }).strict().safeParse(req.body);
    if (!value.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid accepting state');
    const now = new Date();
    await db!.$transaction(async (tx) => {
      const updated = await tx.shop.updateMany({
        where: {
          id: u.shopId,
          OR: [{ status: 'active' }, { status: 'trial', trialEndsAt: { gt: now } }],
        },
        data: { accepting: value.data.accepting },
      });
      if (!updated.count) throw new HttpError(403, 'SHOP_INACTIVE', 'Shop access unavailable');
      await tx.activityLog.create({
        data: {
          actorId: u.id,
          action: value.data.accepting ? 'shop_resume_orders' : 'shop_pause_orders',
          details: u.shopId,
          ip: req.ip ?? '',
        },
      });
    });
    res.sendStatus(204);
  });
  return router;
}
