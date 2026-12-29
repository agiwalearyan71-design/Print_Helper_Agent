import { Router } from 'express';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import QRCode from 'qrcode';
import { newAgentKey, hashAgentKey } from '../agent/router.js';
import { requireSession } from '../auth/session.js';
import { verifyPasswordAndUpgrade } from '../auth/password.js';
import { HttpError } from '../../middleware/errors.js';
import { effectiveStatus } from '../admin/dashboard.js';
import { acceptOrderReview, cancelShopOrder, rejectOrderReview } from './order-review.js';
import { paymentEligibility, recordCashPaid } from './payments.js';
import { getShopSetupState, requireSetupComplete } from './onboarding.js';
import { savePricingConfiguration } from './pricing.js';
import { buildUpiPaymentUri } from './upi.js';
import { cancelPrintSession, confirmPrintSettings, consumePrintDocumentAuthorization, failPrintStream, finishPrintAttempt, startBrowserPrint, type PrintObjectStorage } from './browser-print.js';
const profileSchema = z
  .object({
    shopName: z.string().trim().min(2).max(100).optional(),
    contactEmail: z.union([z.email(), z.literal('')]).optional(),
    contactPhone: z.string().trim().max(30).optional(),
    address: z.string().trim().max(300).optional(),
    currentPassword: z.string().min(1).max(128),
  })
  .strict();
const upgradeRequestSchema = z
  .object({ planId: z.uuid(), note: z.string().trim().max(500).default('') })
  .strict();
const orderReviewSchema = z.object({ expectedUpdatedAt: z.iso.datetime(), reason: z.string().trim().min(1).max(500) }).strict();
const orderIdSchema = z.uuid();
const printSessionSchema = z.object({ requestKey: z.string().regex(/^[A-Za-z0-9._:-]{8,120}$/), isReprint: z.boolean(), reprintReason: z.string().trim().max(500).optional() }).strict();
const printSettingsSchema = z.object({ expectedUpdatedAt: z.iso.datetime() }).strict();
const printFinishSchema = z.object({ expectedUpdatedAt: z.iso.datetime(), outcome: z.enum(['success', 'failure', 'cancelled']), reason: z.string().trim().max(500).optional() }).strict();
const pricingConfigurationSchema = z.object({
  minimumOrderPaise: z.number().int().min(0).max(100_000_000),
  serviceChargePaise: z.number().int().min(0).max(100_000_000),
  rules: z.array(z.object({ paperSize: z.enum(['A4', 'A3']), colourMode: z.enum(['bw', 'colour']), duplex: z.boolean(), pricePerSheetPaise: z.number().int().min(0).max(100_000_000) }).strict()).length(8),
}).strict();
const paymentConfigurationSchema = z.object({
  upiEnabled: z.boolean(), upiVpa: z.string().trim().max(255).optional(), upiPayeeName: z.string().trim().max(100).optional(),
  razorpayEnabled: z.boolean(),
  currentPassword: z.string().min(1).max(128),
}).strict();
async function requireFreshPassword(db: PrismaClient, userId: string, password: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  const result = await verifyPasswordAndUpgrade(password, user?.passwordHash);
  if (!user || !result.valid) throw new HttpError(401, 'FRESH_AUTH_REQUIRED', 'Verify your current password before changing sensitive account settings.');
  if (result.upgradedHash) {
    const updated = await db.user.updateMany({ where: { id: userId, passwordHash: user.passwordHash }, data: { passwordHash: result.upgradedHash } });
    if (updated.count !== 1) throw new HttpError(401, 'FRESH_AUTH_REQUIRED', 'Verify your current password before changing sensitive account settings.');
  }
}
function printBearer(req: Parameters<typeof requireSession>[1]) {
  const header = req.get('Authorization') ?? '';
  const match = /^Bearer ([a-f0-9]{64})$/.exec(header);
  if (!match) throw new HttpError(404, 'PRINT_ACCESS_NOT_FOUND', 'Print access not found.');
  return match[1]!;
}
export function shopRouter(db?: PrismaClient, printStorage?: PrintObjectStorage) {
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
  router.get('/setup', async (req, res) => {
    const u = await owner(req);
    const [setup, rules, pricingSettings, paymentPolicy] = await Promise.all([
      getShopSetupState(db!, u.shopId),
      db!.shopPricingRule.findMany({ where: { shopId: u.shopId, retiredAt: null }, orderBy: [{ paperSize: 'asc' }, { colourMode: 'asc' }, { duplex: 'asc' }] }),
      db!.shopPricingSettings.findUnique({ where: { shopId: u.shopId } }),
      db!.shopPaymentPolicy.findUnique({ where: { shopId: u.shopId }, select: { upiEnabled: true, upiVpa: true, upiPayeeName: true, onlineEnabled: true, onlineProvider: true, onlineSetupStatus: true, cashEnabled: true } }),
    ]);
    res.json({ setup, rules, pricingSettings: pricingSettings ?? { minimumOrderPaise: 0, serviceChargePaise: 0 }, paymentPolicy: paymentPolicy ?? { upiEnabled: false, upiVpa: null, upiPayeeName: null, onlineEnabled: false, onlineProvider: null, onlineSetupStatus: 'disconnected', cashEnabled: false } });
  });
  router.put('/setup/pricing', async (req, res) => {
    const u = await owner(req), parsed = pricingConfigurationSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_PRICING_CONFIGURATION', 'Provide all eight supported pricing rules and valid paise charges.');
    const settings = await savePricingConfiguration(db!, { ...parsed.data, shopId: u.shopId, actorId: u.id, ip: req.ip });
    res.json({ settings, setup: await getShopSetupState(db!, u.shopId) });
  });
  router.put('/setup/payment', async (req, res) => {
    const u = await owner(req), parsed = paymentConfigurationSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_PAYMENT_CONFIGURATION', 'Provide a valid payment setup.');
    await requireFreshPassword(db!, u.id, parsed.data.currentPassword);
    if (parsed.data.upiEnabled && (!parsed.data.upiVpa || !parsed.data.upiPayeeName)) throw new HttpError(400, 'UPI_CONFIGURATION_REQUIRED', 'UPI VPA and payee name are required when UPI is enabled.');
    const policy = await db!.$transaction(async (tx) => {
      const value = await tx.shopPaymentPolicy.upsert({ where: { shopId: u.shopId }, create: { shopId: u.shopId, requireVerifiedBeforeDispatch: true, upiEnabled: parsed.data.upiEnabled, upiVpa: parsed.data.upiVpa ?? null, upiPayeeName: parsed.data.upiPayeeName ?? null, onlineEnabled: false, onlineProvider: parsed.data.razorpayEnabled ? 'razorpay' : null, onlineSetupStatus: parsed.data.razorpayEnabled ? 'pending' : 'disconnected', updatedById: u.id }, update: { requireVerifiedBeforeDispatch: true, upiEnabled: parsed.data.upiEnabled, upiVpa: parsed.data.upiVpa ?? null, upiPayeeName: parsed.data.upiPayeeName ?? null, onlineEnabled: false, onlineProvider: parsed.data.razorpayEnabled ? 'razorpay' : null, onlineSetupStatus: parsed.data.razorpayEnabled ? 'pending' : 'disconnected', updatedById: u.id } });
      await tx.activityLog.create({ data: { actorId: u.id, action: 'shop_payment_configuration_updated', details: `${u.shopId}:${parsed.data.upiEnabled ? 'upi' : ''}${parsed.data.razorpayEnabled ? ':razorpay-pending' : ''}`, ip: req.ip ?? '' } });
      return value;
    });
    res.json({ policy, setup: await getShopSetupState(db!, u.shopId), razorpay: { status: 'pending', enabled: false, message: 'Razorpay merchant onboarding and signed webhook credentials are not configured.' } });
  });
  router.get('/orders/:orderId/payment/upi-qr', async (req, res) => {
    const u = await owner(req), orderId = orderIdSchema.safeParse(req.params.orderId);
    if (!orderId.success) throw new HttpError(400, 'INVALID_ORDER_ID', 'Invalid order identifier.');
    const order = await db!.printOrder.findFirst({ where: { id: orderId.data, shopId: u.shopId }, include: { priceSnapshot: true } });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    const policy = await db!.shopPaymentPolicy.findUnique({ where: { shopId: u.shopId } });
    if (!policy?.upiEnabled || !policy.upiVpa || !policy.upiPayeeName) throw new HttpError(409, 'UPI_NOT_CONFIGURED', 'UPI is not configured for this shop.');
    if (!order.priceSnapshot) throw new HttpError(409, 'PRICE_NOT_FINAL', 'A trusted server quote is required before displaying payment.');
    const upiUri = buildUpiPaymentUri({ vpa: policy.upiVpa, payeeName: policy.upiPayeeName, amountPaise: order.priceSnapshot.amountPaise, orderId: order.id });
    res.json({ orderId: order.id, amountPaise: order.priceSnapshot.amountPaise, currency: order.priceSnapshot.currency, upiUri, qrDataUrl: await QRCode.toDataURL(upiUri, { errorCorrectionLevel: 'M', margin: 1, width: 256 }), verified: false, notice: 'This QR is a payment request, not proof of payment.' });
  });
  router.patch('/profile', async (req, res) => {
    const u = await owner(req),
      parsed = profileSchema.safeParse(req.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length)
      throw new HttpError(400, 'INVALID_INPUT', 'Invalid shop profile');
    await requireFreshPassword(db!, u.id, parsed.data.currentPassword);
    const { shopName, currentPassword: _currentPassword, ...profileData } = parsed.data;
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
  router.post('/orders/:orderId/accept', async (req, res) => {
    const u = await owner(req);
    const orderId = orderIdSchema.safeParse(req.params.orderId);
    const input = orderReviewSchema.safeParse(req.body);
    if (!orderId.success || !input.success)
      throw new HttpError(400, 'INVALID_INPUT', 'Provide a current order version and review reason.');
    res.json(await acceptOrderReview(db!, {
      orderId: orderId.data, shopId: u.shopId, actorId: u.id,
      expectedUpdatedAt: new Date(input.data.expectedUpdatedAt), reason: input.data.reason, ip: req.ip,
    }));
  });
  router.post('/orders/:orderId/reject', async (req, res) => {
    const u = await owner(req);
    const orderId = orderIdSchema.safeParse(req.params.orderId);
    const input = orderReviewSchema.safeParse(req.body);
    if (!orderId.success || !input.success)
      throw new HttpError(400, 'INVALID_INPUT', 'Provide a current order version and review reason.');
    res.json(await rejectOrderReview(db!, {
      orderId: orderId.data, shopId: u.shopId, actorId: u.id,
      expectedUpdatedAt: new Date(input.data.expectedUpdatedAt), reason: input.data.reason, ip: req.ip,
    }));
  });
  router.post('/orders/:orderId/cancel', async (req, res) => {
    const u = await owner(req);
    const orderId = orderIdSchema.safeParse(req.params.orderId);
    const input = orderReviewSchema.safeParse(req.body);
    if (!orderId.success || !input.success)
      throw new HttpError(400, 'INVALID_INPUT', 'Provide a current order version and cancellation reason.');
    res.json(await cancelShopOrder(db!, {
      orderId: orderId.data, shopId: u.shopId, actorId: u.id,
      expectedUpdatedAt: new Date(input.data.expectedUpdatedAt), reason: input.data.reason, ip: req.ip,
    }));
  });
  router.post('/orders/:orderId/print-session', async (req, res) => {
    const u = await owner(req), orderId = orderIdSchema.safeParse(req.params.orderId), input = printSessionSchema.safeParse(req.body);
    if (!orderId.success || !input.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid print session request.');
    if (!printStorage) throw new HttpError(503, 'PRINT_STORAGE_UNAVAILABLE', 'Private normalized document storage is not configured.');
    res.status(201).json(await startBrowserPrint(db!, { orderId: orderId.data, shopId: u.shopId, actorId: u.id, ...input.data }));
  });
  router.get('/orders/:orderId/print-jobs/:jobId/document', async (req, res) => {
    const u = await owner(req), orderId = orderIdSchema.safeParse(req.params.orderId), jobId = orderIdSchema.safeParse(req.params.jobId);
    if (!orderId.success || !jobId.success) throw new HttpError(404, 'PRINT_ACCESS_NOT_FOUND', 'Print access not found.');
    if (!printStorage) throw new HttpError(503, 'PRINT_STORAGE_UNAVAILABLE', 'Private normalized document storage is not configured.');
    const token = printBearer(req);
    const file = await consumePrintDocumentAuthorization(db!, { jobId: jobId.data, orderId: orderId.data, shopId: u.shopId, actorId: u.id, token });
    res.setHeader('X-Print-Job-Updated-At', file.updatedAt.toISOString());
    try {
      const object = await printStorage.openObject(file.key);
      const digest = createHash('sha256');
      const verifier = new Transform({
        transform(chunk: Buffer, _encoding, callback) { digest.update(chunk); callback(null, chunk); },
        flush(callback) { callback(digest.digest('hex') === file.sha256 ? undefined : new Error('Normalized print artifact integrity check failed.')); },
      });
      const extension = file.contentType === 'application/pdf' ? 'pdf' : file.contentType === 'image/png' ? 'png' : 'jpg';
      res.status(200).set({
        'Content-Type': file.contentType,
        'Content-Disposition': `inline; filename="print-preview.${extension}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store, private',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      if (object.contentLength !== undefined) res.setHeader('Content-Length', String(object.contentLength));
      try { await pipeline(object.body, verifier, res); }
      catch { await failPrintStream(db!, { jobId: jobId.data, shopId: u.shopId, actorId: u.id }); if (!res.destroyed) res.destroy(); }
    } catch {
      await failPrintStream(db!, { jobId: jobId.data, shopId: u.shopId, actorId: u.id });
      if (!res.headersSent) throw new HttpError(503, 'PRINT_DOCUMENT_UNAVAILABLE', 'The validated print document could not be opened. Start a new explicit attempt after reviewing the failure.');
      if (!res.destroyed) res.destroy();
    }
  });
  router.post('/print-jobs/:jobId/settings-confirm', async (req, res) => {
    const u = await owner(req), jobId = orderIdSchema.safeParse(req.params.jobId), input = printSettingsSchema.safeParse(req.body);
    if (!jobId.success || !input.success) throw new HttpError(400, 'INVALID_INPUT', 'Refresh and confirm the displayed print settings.');
    res.json(await confirmPrintSettings(db!, { jobId: jobId.data, shopId: u.shopId, actorId: u.id, token: printBearer(req), expectedUpdatedAt: new Date(input.data.expectedUpdatedAt) }));
  });
  router.post('/print-jobs/:jobId/finish', async (req, res) => {
    const u = await owner(req), jobId = orderIdSchema.safeParse(req.params.jobId), input = printFinishSchema.safeParse(req.body);
    if (!jobId.success || !input.success) throw new HttpError(400, 'INVALID_INPUT', 'Provide a print attempt outcome.');
    res.json(await finishPrintAttempt(db!, { jobId: jobId.data, shopId: u.shopId, actorId: u.id, token: printBearer(req), expectedUpdatedAt: new Date(input.data.expectedUpdatedAt), outcome: input.data.outcome, reason: input.data.reason }));
  });
  router.post('/print-jobs/:jobId/cancel', async (req, res) => {
    const u = await owner(req), jobId = orderIdSchema.safeParse(req.params.jobId), input = z.object({ expectedUpdatedAt: z.iso.datetime(), reason: z.string().trim().min(1).max(500) }).strict().safeParse(req.body);
    if (!jobId.success || !input.success) throw new HttpError(400, 'INVALID_INPUT', 'Provide a print-session cancellation reason.');
    res.json(await cancelPrintSession(db!, { jobId: jobId.data, shopId: u.shopId, actorId: u.id, token: printBearer(req), expectedUpdatedAt: new Date(input.data.expectedUpdatedAt), reason: input.data.reason }));
  });
  router.post('/orders/:orderId/cash-paid', async (req, res) => {
    const u = await owner(req);
    const orderId = orderIdSchema.safeParse(req.params.orderId);
    const input = z.object({ reason: z.string().trim().min(1).max(500), idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,120}$/) }).strict().safeParse(req.body);
    if (!orderId.success || !input.success)
      throw new HttpError(400, 'INVALID_INPUT', 'Provide a cash collection reason and request key.');
    res.status(201).json(await recordCashPaid(db!, {
      orderId: orderId.data, shopId: u.shopId, actorId: u.id,
      reason: input.data.reason, idempotencyKey: input.data.idempotencyKey,
    }));
  });
  router.post('/payment-policy/cash', async (req, res) => {
    const u = await owner(req);
    const input = z.object({ enabled: z.boolean(), reason: z.string().trim().min(1).max(500) }).strict().safeParse(req.body);
    if (!input.success) throw new HttpError(400, 'INVALID_INPUT', 'Provide an explicit cash policy decision and reason.');
    await db!.$transaction(async (tx) => {
      await tx.shopPaymentPolicy.upsert({
        where: { shopId: u.shopId },
        create: { shopId: u.shopId, requireVerifiedBeforeDispatch: true, cashEnabled: input.data.enabled, updatedById: u.id },
        update: { requireVerifiedBeforeDispatch: true, cashEnabled: input.data.enabled, updatedById: u.id },
      });
      await tx.activityLog.create({ data: { actorId: u.id, action: input.data.enabled ? 'cash_payment_enabled' : 'cash_payment_disabled', details: `${u.shopId}: ${input.data.reason}`, ip: req.ip ?? '' } });
    });
    res.sendStatus(204);
  });
  router.get('/dashboard', async (req, res) => {
    const u = await owner(req);
    const setup = await getShopSetupState(db!, u.shopId);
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
        const [orders, devices, subscriptions, count, paid, paymentPolicy] = await Promise.all([
          tx.printOrder.findMany({
            where: { shopId: u.shopId },
            orderBy: { createdAt: 'desc' },
            take: 200,
            select: {
              id: true, status: true, amountPaise: true, paidAt: true,
              reviewStatus: true, reviewedAt: true, reviewedById: true, reviewReason: true,
              expiresAt: true, expiredAt: true, cancelledAt: true, cancelledById: true, cancelReason: true,
              createdAt: true, updatedAt: true,
              priceSnapshot: { select: { amountPaise: true, currency: true, ruleVersion: true, options: true, calculation: true, createdAt: true } },
              paymentAttempts: { orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, method: true, status: true, amountPaise: true, currency: true, customerReference: true, verifiedAt: true, failureCode: true, expiresAt: true, createdAt: true } },
              printJobs: { orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, status: true, isReprint: true, reprintReason: true, createdAt: true, finishedAt: true, outcomeReason: true } },
              files: {
                orderBy: { createdAt: 'asc' }, take: 20,
                select: {
                  id: true, originalName: true, detectedContentType: true, bytes: true, status: true,
                  securityStatus: true, securityCheckedAt: true, sha256: true, normalizedKey: true,
                  pageCount: true, failureCode: true, normalizedContentType: true, normalizedSha256: true, createdAt: true,
                },
              },
              uploadSessions: {
                orderBy: { createdAt: 'desc' }, take: 1,
                select: { id: true, status: true, printOptions: true, clientFileName: true },
              },
            },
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
          tx.paymentAttempt.aggregate({
            where: { shopId: u.shopId, status: 'verified' },
            _sum: { amountPaise: true },
          }),
          tx.shopPaymentPolicy.findUnique({ where: { shopId: u.shopId }, select: { requireVerifiedBeforeDispatch: true, cashEnabled: true, upiEnabled: true, onlineEnabled: true } }),
        ]);
        return {
          shop: { ...shop, accepting: shop.accepting && setup.complete },
          setup,
          orders: orders.map((order) => ({
            ...order,
            paymentEligibility: paymentEligibility({ amountPaise: order.priceSnapshot?.amountPaise ?? null, policy: paymentPolicy, attempts: order.paymentAttempts, legacyPaidAt: order.paidAt }),
          })),
          paymentPolicy: paymentPolicy ?? { requireVerifiedBeforeDispatch: true, cashEnabled: false, upiEnabled: false, onlineEnabled: false },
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
    if (value.data.accepting) await requireSetupComplete(db!, u.shopId);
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
