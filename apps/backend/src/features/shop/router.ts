import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { newAgentKey, hashAgentKey } from '../agent/router.js';
import { requireSession } from '../auth/session.js';
import { HttpError } from '../../middleware/errors.js';
import { effectiveStatus } from '../admin/dashboard.js';
const profileSchema = z
  .object({
    shopName: z.string().trim().min(2).max(100).optional(),
    contactEmail: z.union([z.email(), z.literal('')]).optional(),
    contactPhone: z.string().trim().max(30).optional(),
    address: z.string().trim().max(300).optional(),
  })
  .strict();
const upgradeRequestSchema = z
  .object({ planId: z.uuid(), note: z.string().trim().max(500).default('') })
  .strict();
export function shopRouter(db?: PrismaClient) {
  const router = Router();
  async function owner(req: Parameters<typeof requireSession>[1]) {
    const u = await requireSession(db, req);
    if (u.role !== 'cafe_owner' || !u.shopId)
      throw new HttpError(403, 'FORBIDDEN', 'Shop owner access required');
    return { ...u, shopId: u.shopId };
  }
  router.get('/profile', async (req, res) => {
    const u = await owner(req);
    const [shop, profile] = await Promise.all([
      db!.shop.findUniqueOrThrow({ where: { id: u.shopId }, select: { name: true } }),
      db!.shopProfile.upsert({
        where: { shopId: u.shopId },
        create: { shopId: u.shopId },
        update: {},
      }),
    ]);
    res.json({ shopName: shop.name, ...profile });
  });
  router.patch('/profile', async (req, res) => {
    const u = await owner(req),
      parsed = profileSchema.safeParse(req.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length)
      throw new HttpError(400, 'INVALID_INPUT', 'Invalid shop profile');
    const { shopName, ...profileData } = parsed.data;
    const profile = await db!.$transaction(async (tx) => {
      if (shopName) await tx.shop.update({ where: { id: u.shopId }, data: { name: shopName } });
      const value = await tx.shopProfile.upsert({
        where: { shopId: u.shopId },
        create: { shopId: u.shopId, ...profileData },
        update: profileData,
      });
      await tx.activityLog.create({
        data: {
          actorId: u.id,
          action: 'shop_profile_updated',
          details: u.shopId,
          ip: req.ip ?? '',
        },
      });
      const updatedShop = await tx.shop.findUniqueOrThrow({
        where: { id: u.shopId },
        select: { name: true },
      });
      return { value, shopName: updatedShop.name };
    });
    res.json({ shopName: profile.shopName, ...profile.value });
  });
  router.get('/subscription/plans', async (req, res) => {
    await owner(req);
    res.json(
      await db!.subscriptionPlan.findMany({
        where: { active: true },
        orderBy: { pricePaise: 'asc' },
        select: {
          id: true,
          code: true,
          name: true,
          description: true,
          pricePaise: true,
          durationDays: true,
          features: true,
        },
      }),
    );
  });
  router.get('/subscription/upgrade-requests', async (req, res) => {
    const u = await owner(req);
    res.json(
      await db!.upgradeRequest.findMany({
        where: { shopId: u.shopId },
        orderBy: { createdAt: 'desc' },
        include: {
          plan: {
            select: {
              code: true,
              name: true,
              pricePaise: true,
              durationDays: true,
              features: true,
            },
          },
        },
      }),
    );
  });
  router.post('/subscription/upgrade-requests', async (req, res) => {
    const u = await owner(req),
      parsed = upgradeRequestSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid upgrade request');
    const request = await db!.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${u.shopId} FOR UPDATE`;
      const plan = await tx.subscriptionPlan.findFirst({
        where: { id: parsed.data.planId, active: true },
        select: { id: true },
      });
      if (!plan) throw new HttpError(404, 'PLAN_NOT_FOUND', 'Active plan not found');
      const pending = await tx.upgradeRequest.findFirst({
        where: { shopId: u.shopId, status: 'pending' },
        select: { id: true },
      });
      if (pending)
        throw new HttpError(409, 'UPGRADE_REQUEST_PENDING', 'A request is already awaiting review');
      const created = await tx.upgradeRequest.create({
        data: { shopId: u.shopId, planId: plan.id, note: parsed.data.note },
        select: { id: true, planId: true, status: true, note: true, createdAt: true },
      });
      await tx.activityLog.create({
        data: { actorId: u.id, action: 'upgrade_requested', details: created.id, ip: req.ip ?? '' },
      });
      return created;
    });
    res.status(202).json(request);
  });
  router.get('/dashboard', async (req, res) => {
    const u = await owner(req);
    const result = await db!.$transaction(
      async (tx) => {
        const shop = await tx.shop.findUniqueOrThrow({
          where: { id: u.shopId },
          select: {
            name: true,
            code: true,
            status: true,
            trialEndsAt: true,
            accessEndsAt: true,
            accepting: true,
          },
        });
        if (!['active', 'trial'].includes(effectiveStatus(shop, new Date())))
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
            select: {
              id: true,
              plan: true,
              status: true,
              pricePaise: true,
              features: true,
              assignedAt: true,
              startsAt: true,
              endsAt: true,
            },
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
          subscriptions: subscriptions.map((subscription) => ({
            ...subscription,
            status:
              subscription.status === 'active' && subscription.endsAt <= new Date()
                ? 'expired'
                : subscription.status,
          })),
          currentPlan:
            subscriptions.find(
              (subscription) =>
                subscription.status === 'active' &&
                subscription.startsAt <= new Date() &&
                subscription.endsAt > new Date(),
            ) ?? null,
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
          OR: [
            { status: 'active', OR: [{ accessEndsAt: null }, { accessEndsAt: { gt: now } }] },
            { status: 'trial', trialEndsAt: { gt: now } },
          ],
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
  router.post('/devices', async (req, res) => {
    const u = await owner(req);
    const value = z
      .object({ name: z.string().trim().min(2).max(100) })
      .strict()
      .safeParse(req.body);
    if (!value.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid device name');
    const key = newAgentKey();
    const device = await db!.$transaction(async (tx) => {
      const now = new Date();
      const shop = await tx.shop.findFirst({
        where: {
          id: u.shopId,
          OR: [
            { status: 'active', OR: [{ accessEndsAt: null }, { accessEndsAt: { gt: now } }] },
            { status: 'trial', trialEndsAt: { gt: now } },
          ],
        },
      });
      if (!shop) throw new HttpError(403, 'SHOP_INACTIVE', 'Shop access unavailable');
      const d = await tx.device.create({
        data: {
          shopId: u.shopId,
          name: value.data.name,
          keyHash: hashAgentKey(key),
          keyPrefix: key.slice(0, 18),
        },
      });
      await tx.activityLog.create({
        data: { actorId: u.id, action: 'device_registered', details: d.id, ip: req.ip ?? '' },
      });
      return d;
    });
    res.status(201).json({ id: device.id, name: device.name, key });
  });
  return router;
}
