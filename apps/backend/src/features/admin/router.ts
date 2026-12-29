import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { HttpError } from '../../middleware/errors.js';
import { requireAdmin } from '../auth/session.js';
import { hashPassword, passwordSchema, usernameSchema } from '../auth/password.js';
import { dashboard, effectiveStatus } from './dashboard.js';
import type { Config } from '../../config/env.js';
import { approveRegistration, rejectRegistration } from '../auth/registration.js';
import { enqueueEmail } from '../notifications/outbox.js';
import { createPricingRule } from '../shop/pricing.js';
const createSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    username: usernameSchema,
    email: z
      .email()
      .transform((value) => value.toLowerCase())
      .optional(),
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
const planSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2)
      .max(40)
      .regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(500).default(''),
    pricePaise: z.number().int().min(0).max(100000000),
    durationDays: z.number().int().min(1).max(3650),
    features: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
    active: z.boolean().default(true),
  })
  .strict();
const rejectSchema = z.object({ reviewNote: z.string().trim().max(500).default('') }).strict();
const assignPlanSchema = z.object({ planId: z.uuid() }).strict();
const pricingRuleSchema = z.object({
  paperSize: z.enum(['A4', 'A3']), colourMode: z.enum(['bw', 'colour']),
  duplex: z.boolean(), pricePerSheetPaise: z.number().int().min(0).max(100_000_000),
}).strict();
const subscriptionActionSchema = z
  .object({ action: z.enum(['pause', 'reactivate', 'cancel']) })
  .strict();
const upgradeActionSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    note: z.string().trim().max(500).default(''),
  })
  .strict();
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
export function adminRouter(db?: PrismaClient, config?: Config) {
  const router = Router();
  router.get('/dashboard', async (req, res) => {
    await requireAdmin(db, req);
    res.json(await dashboard(db!));
  });
  router.get('/registrations', async (req, res) => {
    await requireAdmin(db, req);
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
    if (!['pending', 'approved', 'rejected', 'all'].includes(status))
      throw new HttpError(400, 'INVALID_INPUT', 'Invalid registration status');
    res.json(
      await db!.registrationRequest.findMany({
        where: status === 'all' ? {} : { status: status as 'pending' | 'approved' | 'rejected' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          shopName: true,
          username: true,
          email: true,
          contactPhone: true,
          address: true,
          status: true,
          reviewNote: true,
          createdAt: true,
        },
      }),
    );
  });
  router.post('/registrations/:id/approve', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id);
    let result;
    try {
      result = await approveRegistration(db!, id, actor.id, req.ip ?? '', `${config?.APP_ORIGIN ?? 'http://localhost:5173'}/login`);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new HttpError(409, 'CONFLICT', 'Username or email is already in use');
      throw error;
    }
    res.status(201).json(result.shop);
  });
  router.post('/registrations/:id/reject', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id);
    const { reviewNote } = input(rejectSchema, req.body);
    await rejectRegistration(db!, id, actor.id, req.ip ?? '', reviewNote);
    res.sendStatus(204);
  });
  router.get('/plans', async (req, res) => {
    await requireAdmin(db, req);
    res.json(await db!.subscriptionPlan.findMany({ orderBy: { pricePaise: 'asc' } }));
  });
  router.post('/plans', async (req, res) => {
    const actor = await requireAdmin(db, req),
      data = input(planSchema, req.body);
    try {
      const plan = await db!.subscriptionPlan.create({ data });
      await db!.activityLog.create({
        data: { actorId: actor.id, action: 'plan_created', details: plan.code, ip: req.ip ?? '' },
      });
      res.status(201).json(plan);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new HttpError(409, 'CONFLICT', 'Plan code already exists');
      throw error;
    }
  });
  router.patch('/plans/:id', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id),
      data = input(planSchema.partial(), req.body);
    if (!Object.keys(data).length)
      throw new HttpError(400, 'INVALID_INPUT', 'No plan updates provided');
    try {
      const plan = await db!.subscriptionPlan.update({ where: { id }, data });
      await db!.activityLog.create({
        data: { actorId: actor.id, action: 'plan_updated', details: plan.code, ip: req.ip ?? '' },
      });
      res.json(plan);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025')
        throw new HttpError(404, 'NOT_FOUND', 'Plan not found');
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new HttpError(409, 'CONFLICT', 'Plan code already exists');
      throw error;
    }
  });
  router.post('/shops/:id/subscription', async (req, res) => {
    const actor = await requireAdmin(db, req),
      shopId = identifier(req.params.id);
    const { planId } = input(assignPlanSchema, req.body);
    const subscription = await db!.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${shopId} FOR UPDATE`;
      const plan = await tx.subscriptionPlan.findFirst({ where: { id: planId, active: true } });
      if (!plan) throw new HttpError(404, 'PLAN_NOT_FOUND', 'Active plan not found');
      const shop = await tx.shop.findUnique({
        where: { id: shopId },
        select: { id: true, code: true, name: true },
      });
      if (!shop) throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
      const startsAt = new Date(),
        endsAt = new Date(startsAt.getTime() + plan.durationDays * day);
      await tx.subscription.updateMany({
        where: { shopId, status: { in: ['active', 'paused'] } },
        data: { status: 'cancelled' },
      });
      const item = await tx.subscription.create({
        data: {
          shopId,
          plan: plan.code,
          status: 'active',
          pricePaise: plan.pricePaise,
          features: plan.features,
          assignedAt: startsAt,
          startsAt,
          endsAt,
        },
      });
      await tx.shop.update({
        where: { id: shopId },
        data: { status: 'active', accessEndsAt: endsAt },
      });
      await tx.activityLog.create({
        data: {
          actorId: actor.id,
          action: 'subscription_assigned',
          details: `${shop.code}:${plan.code}`,
          ip: req.ip ?? '',
        },
      });
      const email = await tx.shopProfile.findUnique({ where: { shopId }, select: { contactEmail: true } });
      const owner = await tx.user.findFirst({ where: { shopId, role: 'cafe_owner', enabled: true }, orderBy: { createdAt: 'asc' }, select: { email: true } });
      await enqueueEmail(tx, `subscription:${item.id}:activated`, email?.contactEmail || owner?.email, {
        type: 'subscription_activated', shopName: shop.name, plan: plan.name, pricePaise: plan.pricePaise, endsAt: endsAt.toISOString(),
      });
      return item;
    });
    res.status(201).json(subscription);
  });
  router.post('/subscriptions/:id/action', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id);
    const { action } = input(subscriptionActionSchema, req.body);
    const result = await db!.$transaction(async (tx) => {
      const owner = await tx.subscription.findUnique({ where: { id }, select: { shopId: true } });
      if (!owner) throw new HttpError(404, 'NOT_FOUND', 'Subscription not found');
      await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${owner.shopId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id=${id} FOR UPDATE`;
      const subscription = await tx.subscription.findUnique({
        where: { id },
        include: {
          shop: {
            include: {
              profile: true,
              users: {
                where: { role: 'cafe_owner', enabled: true },
                orderBy: { createdAt: 'asc' },
                take: 1,
                select: { email: true },
              },
            },
          },
        },
      });
      if (!subscription) throw new HttpError(404, 'NOT_FOUND', 'Subscription not found');
      if (subscription.shop.accessEndsAt?.getTime() !== subscription.endsAt.getTime())
        throw new HttpError(
          409,
          'INVALID_STATE',
          'Only the current subscription can change shop access',
        );
      if (action === 'pause') {
        if (subscription.status !== 'active' || subscription.endsAt <= new Date())
          throw new HttpError(
            409,
            'INVALID_STATE',
            'Only a current active subscription can be paused',
          );
        await tx.subscription.update({ where: { id }, data: { status: 'paused' } });
        await tx.shop.update({
          where: { id: subscription.shopId },
          data: { status: 'suspended', accepting: false },
        });
      } else if (action === 'reactivate') {
        if (subscription.status !== 'paused' || subscription.endsAt <= new Date())
          throw new HttpError(
            409,
            'INVALID_STATE',
            'Only a paused, unexpired subscription can be reactivated',
          );
        await tx.subscription.update({ where: { id }, data: { status: 'active' } });
        await tx.shop.update({ where: { id: subscription.shopId }, data: { status: 'active' } });
      } else {
        if (!['active', 'paused'].includes(subscription.status))
          throw new HttpError(409, 'INVALID_STATE', 'Subscription is already inactive');
        await tx.subscription.update({ where: { id }, data: { status: 'cancelled' } });
        await tx.shop.update({
          where: { id: subscription.shopId },
          data: { status: 'expired', accessEndsAt: new Date(), accepting: false },
        });
        await tx.session.updateMany({
          where: { user: { shopId: subscription.shopId }, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await enqueueEmail(tx, `subscription:${id}:${action}`, subscription.shop.profile?.contactEmail || subscription.shop.users[0]?.email, {
        type: action === 'pause' ? 'subscription_paused' : action === 'reactivate' ? 'subscription_reactivated' : 'subscription_cancelled',
        shopName: subscription.shop.name, plan: subscription.plan, endsAt: subscription.endsAt.toISOString(),
      });
      await tx.activityLog.create({
        data: {
          actorId: actor.id,
          action: `subscription_${action}`,
          details: id,
          ip: req.ip ?? '',
        },
      });
      return {
        email: subscription.shop.profile?.contactEmail || subscription.shop.users[0]?.email,
        shopName: subscription.shop.name,
        plan: subscription.plan,
        endsAt: subscription.endsAt,
      };
    });
    res.sendStatus(204);
  });
  router.get('/upgrade-requests', async (req, res) => {
    await requireAdmin(db, req);
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
    if (!['pending', 'approved', 'rejected', 'all'].includes(status))
      throw new HttpError(400, 'INVALID_INPUT', 'Invalid upgrade request status');
    const requests = await db!.upgradeRequest.findMany({
      where: status === 'all' ? {} : { status: status as 'pending' | 'approved' | 'rejected' },
      orderBy: { createdAt: 'asc' },
      include: { shop: { select: { id: true, name: true, code: true } }, plan: true },
    });
    res.json(requests);
  });
  router.post('/upgrade-requests/:id/action', async (req, res) => {
    const actor = await requireAdmin(db, req),
      id = identifier(req.params.id);
    const { action, note } = input(upgradeActionSchema, req.body);
    const result = await db!.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "UpgradeRequest" WHERE id=${id} FOR UPDATE`;
      const request = await tx.upgradeRequest.findUnique({
        where: { id },
        include: { plan: true, shop: { include: { profile: true } } },
      });
      if (!request) throw new HttpError(404, 'NOT_FOUND', 'Upgrade request not found');
      if (request.status !== 'pending')
        throw new HttpError(409, 'INVALID_STATE', 'Upgrade request already reviewed');
      if (action === 'approve') {
        if (!request.plan.active)
          throw new HttpError(409, 'PLAN_INACTIVE', 'Requested plan is inactive');
        await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${request.shopId} FOR UPDATE`;
        const currentShop = await tx.shop.findUnique({
          where: { id: request.shopId },
          select: { status: true },
        });
        if (!currentShop) throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
        if (currentShop.status === 'suspended')
          throw new HttpError(409, 'SHOP_SUSPENDED', 'A suspended shop cannot be upgraded');
        const startsAt = new Date(),
          endsAt = new Date(startsAt.getTime() + request.plan.durationDays * day);
        await tx.subscription.updateMany({
          where: { shopId: request.shopId, status: { in: ['active', 'paused'] } },
          data: { status: 'cancelled' },
        });
        await tx.subscription.create({
          data: {
            shopId: request.shopId,
            plan: request.plan.code,
            status: 'active',
            pricePaise: request.plan.pricePaise,
            features: request.plan.features,
            assignedAt: startsAt,
            startsAt,
            endsAt,
          },
        });
        await tx.shop.update({
          where: { id: request.shopId },
          data: { status: 'active', accessEndsAt: endsAt },
        });
      }
      await tx.upgradeRequest.update({
        where: { id },
        data: {
          status: action === 'approve' ? 'approved' : 'rejected',
          note,
          reviewedAt: new Date(),
          reviewedById: actor.id,
        },
      });
      const owner = await tx.user.findFirst({ where: { shopId: request.shopId, role: 'cafe_owner', enabled: true }, orderBy: { createdAt: 'asc' }, select: { email: true } });
      await enqueueEmail(tx, `upgrade:${id}:${action}`, request.shop.profile?.contactEmail || owner?.email, {
        type: action === 'approve' ? 'upgrade_approved' : 'upgrade_rejected', shopName: request.shop.name, plan: request.plan.name, note,
      });
      await tx.activityLog.create({
        data: { actorId: actor.id, action: `upgrade_${action}`, details: id, ip: req.ip ?? '' },
      });
      const shopOwner = await tx.user.findFirst({
        where: { shopId: request.shopId, role: 'cafe_owner', enabled: true },
        select: { email: true },
      });
      return {
        email: request.shop.profile?.contactEmail || shopOwner?.email,
        shopName: request.shop.name,
        plan: request.plan.name,
      };
    });
    res.sendStatus(204);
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
            profile: { create: { contactEmail: data.email ?? '' } },
          },
        });
        await tx.user.create({
          data: {
            username: data.username,
            email: data.email,
            passwordHash,
            role: 'cafe_owner',
            shopId: s.id,
          },
        });
        await tx.activityLog.create({
          data: { actorId: actor.id, action: 'shop_created', details: s.code, ip: req.ip ?? '' },
        });
        return { id: s.id, code: s.code };
      });
      res.status(201).json(result);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new HttpError(409, 'CONFLICT', 'Shop code, username, or email is already in use');
      throw error;
    }
  });
  router.get('/shops/:id/pricing-rules', async (req, res) => {
    await requireAdmin(db, req);
    const shopId = identifier(req.params.id);
    if (!(await db!.shop.findUnique({ where: { id: shopId }, select: { id: true } })))
      throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    res.json(await db!.shopPricingRule.findMany({ where: { shopId }, orderBy: [{ paperSize: 'asc' }, { colourMode: 'asc' }, { duplex: 'asc' }, { version: 'desc' }] }));
  });
  router.post('/shops/:id/pricing-rules', async (req, res) => {
    const actor = await requireAdmin(db, req), shopId = identifier(req.params.id), data = input(pricingRuleSchema, req.body);
    if (!(await db!.shop.findUnique({ where: { id: shopId }, select: { id: true } })))
      throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    const rule = await createPricingRule(db!, { shopId, actorId: actor.id, ip: req.ip, ...data });
    res.status(201).json(rule);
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
      const shouldNotifyAccountChange =
        (action === 'suspend' && shop.status !== 'suspended') ||
        (action === 'activate' && shop.status !== 'active');
      if (action === 'activate') {
        const latestSubscription = await tx.subscription.findFirst({
          where: { shopId: id },
          orderBy: { assignedAt: 'desc' },
        });
        if (latestSubscription?.status === 'paused')
          throw new HttpError(
            409,
            'SUBSCRIPTION_PAUSED',
            'Reactivate the paused subscription first',
          );
        if (latestSubscription && latestSubscription.status !== 'active')
          throw new HttpError(
            409,
            'SUBSCRIPTION_INACTIVE',
            'Assign a current subscription before reactivating this shop',
          );
        if (latestSubscription && latestSubscription.endsAt <= now)
          throw new HttpError(
            409,
            'SUBSCRIPTION_EXPIRED',
            'Assign a current subscription before reactivating this shop',
          );
        await tx.shop.update({
          where: { id },
          data: { status: 'active', ...(latestSubscription ? {} : { accessEndsAt: null }) },
        });
      }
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
            accessEndsAt: null,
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
      if (shouldNotifyAccountChange) {
        const profile = await tx.shopProfile.findUnique({ where: { shopId: id }, select: { contactEmail: true } });
        const owner = await tx.user.findFirst({ where: { shopId: id, role: 'cafe_owner', enabled: true }, orderBy: { createdAt: 'asc' }, select: { email: true } });
        await enqueueEmail(tx, `shop:${id}:${action}:${shop.updatedAt.toISOString()}`, profile?.contactEmail || owner?.email, {
          type: action === 'activate' ? 'account_activated' : 'account_suspended', shopName: shop.name,
        });
      }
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
