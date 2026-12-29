import { createHash, randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';
import { paymentEligibility } from './payments.js';

const MAX_AUTH_MS = 3 * 60_000;
const printableTypes = new Set(['application/pdf', 'image/jpeg', 'image/png']);
export type PrintObjectStorage = { openObject(key: string): Promise<{ body: NodeJS.ReadableStream; contentLength?: number }>; close?: () => void };
export const printTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export type PrintFileFacts = {
  id?: string; originalName?: string | null; status: string; securityStatus: string; securityCheckedAt: Date | null;
  detectedContentType: string | null; sha256: string | null; pageCount: number | null;
  normalizedKey: string | null; normalizedContentType: string | null; normalizedSha256: string | null;
  failureCode: string | null;
};
export type PrintGateFacts = {
  status: string; reviewStatus: string; expiresAt: Date | null;
  priceAmountPaise: number | null; paymentAttempts: { status: string; amountPaise: number; currency: string }[];
  paymentPolicy: { requireVerifiedBeforeDispatch: boolean } | null;
  shopStatus: string; files: PrintFileFacts[];
};
export function printBlockReason(order: PrintGateFacts, now = new Date()) {
  if (order.status !== 'pending') return 'ORDER_NOT_PENDING';
  if (order.reviewStatus !== 'accepted') return 'SHOP_REVIEW_NOT_ACCEPTED';
  if (order.expiresAt && order.expiresAt <= now) return 'ORDER_EXPIRED';
  if (!['active', 'trial'].includes(order.shopStatus)) return 'SHOP_INACTIVE';
  if (!paymentEligibility({ amountPaise: order.priceAmountPaise, attempts: order.paymentAttempts, policy: order.paymentPolicy }).eligible) return 'PAYMENT_NOT_VERIFIED';
  if (order.files.length !== 1) return 'PRINT_DOCUMENT_UNAVAILABLE';
  const file = order.files[0]!;
  if (file.status !== 'uploaded' || file.securityStatus !== 'passed') return 'SECURITY_NOT_PASSED';
  if (!file.securityCheckedAt || !file.detectedContentType || !file.sha256 || !/^[a-f0-9]{64}$/i.test(file.sha256) || !Number.isSafeInteger(file.pageCount) || (file.pageCount ?? 0) < 1 || file.failureCode !== null)
    return 'SECURITY_EVIDENCE_INCOMPLETE';
  if (!file.normalizedKey || !file.normalizedContentType || !printableTypes.has(file.normalizedContentType) || !file.normalizedSha256 || !/^[a-f0-9]{64}$/i.test(file.normalizedSha256))
    return 'NORMALIZED_DOCUMENT_UNAVAILABLE';
  return undefined;
}

async function lockOrder(tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0], orderId: string, shopId: string) {
  await tx.$queryRaw`SELECT id FROM "PrintOrder" WHERE id=${orderId} AND "shopId"=${shopId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "PrintFile" WHERE "orderId"=${orderId} ORDER BY id FOR UPDATE`;
}
function checkPrintFacts(order: { status: string; reviewStatus: string; expiresAt: Date | null; shop: { status: string }; priceSnapshot: { amountPaise: number } | null; files: PrintFileFacts[]; paymentAttempts: { status: string; amountPaise: number; currency: string }[] }, policy: { requireVerifiedBeforeDispatch: boolean } | null, now: Date) {
  const blocked = printBlockReason({
    status: order.status, reviewStatus: order.reviewStatus, expiresAt: order.expiresAt,
    priceAmountPaise: order.priceSnapshot?.amountPaise ?? null, paymentAttempts: order.paymentAttempts,
    paymentPolicy: policy, shopStatus: order.shop.status, files: order.files,
  }, now);
  if (blocked) throw new HttpError(409, blocked, 'This order is not eligible for browser printing.');
  return order.files[0]!;
}

export async function startBrowserPrint(db: PrismaClient, input: { orderId: string; shopId: string; actorId: string; requestKey: string; isReprint: boolean; reprintReason?: string }, now = new Date()) {
  if (!/^[A-Za-z0-9._:-]{8,120}$/.test(input.requestKey)) throw new HttpError(400, 'INVALID_PRINT_REQUEST_KEY', 'Provide a valid print request key.');
  const reprintReason = input.reprintReason?.trim() ?? '';
  if (input.isReprint && (!reprintReason || reprintReason.length > 500)) throw new HttpError(400, 'REPRINT_REASON_REQUIRED', 'An audited reason is required for a reprint.');
  if (!input.isReprint && reprintReason) throw new HttpError(400, 'UNEXPECTED_REPRINT_REASON', 'A reprint reason is only valid for an explicit reprint.');
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(now.getTime() + MAX_AUTH_MS);
  try {
    const result = await db.$transaction(async (tx) => {
      await lockOrder(tx, input.orderId, input.shopId);
      const order = await tx.printOrder.findFirst({
        where: { id: input.orderId, shopId: input.shopId },
        include: { shop: { select: { status: true, trialEndsAt: true, accessEndsAt: true } }, priceSnapshot: true,
          files: { select: { status: true, securityStatus: true, securityCheckedAt: true, detectedContentType: true, sha256: true, pageCount: true, normalizedKey: true, normalizedContentType: true, normalizedSha256: true, failureCode: true } },
          paymentAttempts: { where: { status: 'verified' }, select: { status: true, amountPaise: true, currency: true } },
          printJobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true } },
        },
      });
      if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
      const policy = await tx.shopPaymentPolicy.findUnique({ where: { shopId: input.shopId }, select: { requireVerifiedBeforeDispatch: true } });
      const shopStatus = order.shop.status === 'active' && order.shop.accessEndsAt && order.shop.accessEndsAt <= now ? 'expired' : order.shop.status === 'trial' && order.shop.trialEndsAt <= now ? 'expired' : order.shop.status;
      const file = checkPrintFacts({ ...order, shop: { status: shopStatus } }, policy, now);
      const latestJob = order.printJobs[0];
      if (latestJob && !input.isReprint) throw new HttpError(409, 'REPRINT_APPROVAL_REQUIRED', 'A prior print attempt exists. An explicit audited reprint approval is required.');
      if (!latestJob && input.isReprint) throw new HttpError(409, 'NOT_A_REPRINT', 'This order has no prior print attempt.');
      const job = await tx.printJob.create({ data: {
        orderId: order.id, shopId: input.shopId, requestKey: input.requestKey, isReprint: input.isReprint,
        reprintReason: input.isReprint ? reprintReason : null, createdById: input.actorId,
        authorization: { create: { orderId: order.id, tokenHash: printTokenHash(token), expiresAt } },
      } });
      await tx.activityLog.create({ data: { actorId: input.actorId, action: input.isReprint ? 'browser_reprint_approved' : 'browser_print_started', details: `${job.id}:${order.id}${input.isReprint ? `:${reprintReason}` : ''}`, ip: '' } });
      return { jobId: job.id, authorizationToken: token, expiresAt, updatedAt: job.updatedAt };
    });
    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      throw new HttpError(409, 'PRINT_ALREADY_ACTIVE', 'A print session already exists or this request key was already used.');
    throw error;
  }
}

export async function consumePrintDocumentAuthorization(db: PrismaClient, input: { jobId: string; orderId: string; shopId: string; actorId: string; token: string }, now = new Date()) {
  const tokenHash = printTokenHash(input.token);
  return db.$transaction(async (tx) => {
    const authorization = await tx.printAuthorization.findFirst({
      where: { jobId: input.jobId, orderId: input.orderId, shopId: input.shopId, tokenHash, status: 'issued', expiresAt: { gt: now }, job: { createdById: input.actorId, status: 'authorized' } },
      include: { job: { include: { order: { include: {
        shop: { select: { status: true, trialEndsAt: true, accessEndsAt: true } },
        priceSnapshot: true,
        files: { select: { id: true, originalName: true, status: true, securityStatus: true, securityCheckedAt: true, detectedContentType: true, sha256: true, pageCount: true, normalizedKey: true, normalizedContentType: true, normalizedSha256: true, failureCode: true } },
        paymentAttempts: { where: { status: 'verified' }, select: { status: true, amountPaise: true, currency: true } },
      } } } } },
    });
    if (!authorization) throw new HttpError(404, 'PRINT_ACCESS_NOT_FOUND', 'Print access not found.');
    await lockOrder(tx, authorization.orderId, input.shopId);
    const order = authorization.job.order;
    const policy = await tx.shopPaymentPolicy.findUnique({ where: { shopId: input.shopId }, select: { requireVerifiedBeforeDispatch: true } });
    const shopStatus = order.shop.status === 'active' && order.shop.accessEndsAt && order.shop.accessEndsAt <= now ? 'expired' : order.shop.status === 'trial' && order.shop.trialEndsAt <= now ? 'expired' : order.shop.status;
    const file = checkPrintFacts({ ...order, shop: { status: shopStatus } }, policy, now);
    const consumed = await tx.printAuthorization.updateMany({ where: { id: authorization.id, status: 'issued', expiresAt: { gt: now } }, data: { status: 'consumed', consumedAt: now } });
    if (consumed.count !== 1) throw new HttpError(409, 'PRINT_ACCESS_EXPIRED', 'Print access was already used or expired.');
    await tx.printJob.update({ where: { id: authorization.jobId }, data: { status: 'previewed', updatedAt: now } });
    await tx.activityLog.create({ data: { actorId: input.actorId, action: 'browser_print_preview_accessed', details: authorization.jobId, ip: '' } });
    return { authorizationId: authorization.id, fileId: file.id, fileName: file.originalName ?? 'print-document', key: file.normalizedKey!, contentType: file.normalizedContentType!, sha256: file.normalizedSha256!, updatedAt: now };
  });
}

export async function confirmPrintSettings(db: PrismaClient, input: { jobId: string; shopId: string; actorId: string; token: string; expectedUpdatedAt: Date }, now = new Date()) {
  const hash = printTokenHash(input.token);
  return db.$transaction(async (tx) => {
    const candidate = await tx.printJob.findFirst({ where: { id: input.jobId, shopId: input.shopId, createdById: input.actorId }, select: { orderId: true } });
    if (!candidate) throw new HttpError(404, 'PRINT_SESSION_NOT_FOUND', 'Print session not found.');
    await lockOrder(tx, candidate.orderId, input.shopId);
    const job = await tx.printJob.findFirst({
      where: { id: input.jobId, shopId: input.shopId, status: 'previewed', createdById: input.actorId, updatedAt: input.expectedUpdatedAt, authorization: { is: { tokenHash: hash, status: 'consumed', expiresAt: { gt: now } } } },
      include: { order: { include: {
        shop: { select: { status: true, trialEndsAt: true, accessEndsAt: true } },
        priceSnapshot: true,
        files: { select: { status: true, securityStatus: true, securityCheckedAt: true, detectedContentType: true, sha256: true, pageCount: true, normalizedKey: true, normalizedContentType: true, normalizedSha256: true, failureCode: true } },
        paymentAttempts: { where: { status: 'verified' }, select: { status: true, amountPaise: true, currency: true } },
      } } },
    });
    if (!job) throw new HttpError(409, 'PRINT_SESSION_STALE', 'Print preview is stale or expired. Start a new explicit print attempt.');
    const policy = await tx.shopPaymentPolicy.findUnique({ where: { shopId: input.shopId }, select: { requireVerifiedBeforeDispatch: true } });
    const shopStatus = job.order.shop.status === 'active' && job.order.shop.accessEndsAt && job.order.shop.accessEndsAt <= now ? 'expired' : job.order.shop.status === 'trial' && job.order.shop.trialEndsAt <= now ? 'expired' : job.order.shop.status;
    checkPrintFacts({ ...job.order, shop: { status: shopStatus } }, policy, now);
    const updated = await tx.printJob.updateMany({ where: { id: job.id, shopId: input.shopId, status: 'previewed', updatedAt: input.expectedUpdatedAt }, data: { status: 'awaiting_shopkeeper_confirmation', settingsConfirmedAt: now, settingsConfirmedById: input.actorId, updatedAt: now } });
    if (updated.count !== 1) throw new HttpError(409, 'PRINT_SESSION_STALE', 'Print preview changed. Refresh before continuing.');
    await tx.activityLog.create({ data: { actorId: input.actorId, action: 'browser_print_settings_confirmed', details: job.id, ip: '' } });
    return { jobId: job.id, status: 'awaiting_shopkeeper_confirmation' as const, updatedAt: now };
  });
}

export async function finishPrintAttempt(db: PrismaClient, input: { jobId: string; shopId: string; actorId: string; token: string; expectedUpdatedAt: Date; outcome: 'success' | 'failure' | 'cancelled'; reason?: string }, now = new Date()) {
  const reason = input.reason?.trim() ?? '';
  if (input.outcome !== 'success' && (!reason || reason.length > 500)) throw new HttpError(400, 'PRINT_OUTCOME_REASON_REQUIRED', 'Give a reason for a failed or cancelled attempt.');
  return db.$transaction(async (tx) => {
    const candidate = await tx.printJob.findFirst({ where: { id: input.jobId, shopId: input.shopId, createdById: input.actorId }, select: { orderId: true } });
    if (!candidate) throw new HttpError(404, 'PRINT_SESSION_NOT_FOUND', 'Print session not found.');
    await lockOrder(tx, candidate.orderId, input.shopId);
    const job = await tx.printJob.findFirst({ where: { id: input.jobId, shopId: input.shopId, createdById: input.actorId, status: 'awaiting_shopkeeper_confirmation', settingsConfirmedById: input.actorId, updatedAt: input.expectedUpdatedAt, authorization: { is: { tokenHash: printTokenHash(input.token), status: 'consumed', expiresAt: { gt: now } } } }, include: { order: { include: { shop: { select: { status: true, trialEndsAt: true, accessEndsAt: true } }, priceSnapshot: true, files: { select: { status: true, securityStatus: true, securityCheckedAt: true, detectedContentType: true, sha256: true, pageCount: true, normalizedKey: true, normalizedContentType: true, normalizedSha256: true, failureCode: true } }, paymentAttempts: { where: { status: 'verified' }, select: { status: true, amountPaise: true, currency: true } } } } } });
    if (!job) throw new HttpError(409, 'PRINT_SESSION_STALE', 'Print session is stale or expired. No automatic retry was started.');
    const policy = await tx.shopPaymentPolicy.findUnique({ where: { shopId: input.shopId }, select: { requireVerifiedBeforeDispatch: true } });
    const shopStatus = job.order.shop.status === 'active' && job.order.shop.accessEndsAt && job.order.shop.accessEndsAt <= now ? 'expired' : job.order.shop.status === 'trial' && job.order.shop.trialEndsAt <= now ? 'expired' : job.order.shop.status;
    checkPrintFacts({ ...job.order, shop: { status: shopStatus } }, policy, now);
    const status = input.outcome === 'success' ? 'completed' : input.outcome === 'failure' ? 'failed' : 'cancelled';
    const updated = await tx.printJob.updateMany({ where: { id: job.id, shopId: input.shopId, status: 'awaiting_shopkeeper_confirmation', updatedAt: input.expectedUpdatedAt }, data: { status, finishedById: input.actorId, finishedAt: now, outcomeReason: input.outcome === 'success' ? 'Shopkeeper reported print attempt complete; physical output is unverified.' : reason, updatedAt: now } });
    if (updated.count !== 1) throw new HttpError(409, 'PRINT_SESSION_STALE', 'Print session changed.');
    await tx.printAuthorization.updateMany({ where: { jobId: job.id, shopId: input.shopId, status: 'consumed' }, data: { status: 'revoked', revokedAt: now } });
    await tx.activityLog.create({ data: { actorId: input.actorId, action: `browser_print_${input.outcome}`, details: `${job.id}:${input.outcome === 'success' ? 'shopkeeper_reported_complete' : reason}`, ip: '' } });
    return { jobId: job.id, status, physicalOutputVerified: false as const };
  });
}

export async function cancelPrintSession(db: PrismaClient, input: { jobId: string; shopId: string; actorId: string; token: string; expectedUpdatedAt: Date; reason: string }, now = new Date()) {
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) throw new HttpError(400, 'PRINT_CANCEL_REASON_REQUIRED', 'Give a reason for cancelling this print session.');
  return db.$transaction(async (tx) => {
    const job = await tx.printJob.findFirst({ where: { id: input.jobId, shopId: input.shopId, createdById: input.actorId, status: { in: ['authorized', 'previewed'] }, updatedAt: input.expectedUpdatedAt, authorization: { is: { tokenHash: printTokenHash(input.token), status: { in: ['issued', 'consumed'] }, expiresAt: { gt: now } } } } });
    if (!job) throw new HttpError(409, 'PRINT_SESSION_STALE', 'Print session cannot be cancelled because it is stale or expired.');
    const updated = await tx.printJob.updateMany({ where: { id: job.id, shopId: input.shopId, status: { in: ['authorized', 'previewed'] }, updatedAt: input.expectedUpdatedAt }, data: { status: 'cancelled', finishedById: input.actorId, finishedAt: now, outcomeReason: reason, updatedAt: now } });
    if (updated.count !== 1) throw new HttpError(409, 'PRINT_SESSION_STALE', 'Print session changed.');
    await tx.printAuthorization.updateMany({ where: { jobId: job.id, shopId: input.shopId, status: { in: ['issued', 'consumed'] } }, data: { status: 'revoked', revokedAt: now } });
    await tx.activityLog.create({ data: { actorId: input.actorId, action: 'browser_print_cancelled', details: `${job.id}:${reason}`, ip: '' } });
    return { jobId: job.id, status: 'cancelled' as const };
  });
}

export async function failPrintStream(db: PrismaClient, input: { jobId: string; shopId: string; actorId: string; now?: Date }) {
  const now = input.now ?? new Date();
  await db.$transaction(async (tx) => {
    const result = await tx.printJob.updateMany({ where: { id: input.jobId, shopId: input.shopId, status: 'previewed' }, data: { status: 'failed', finishedById: input.actorId, finishedAt: now, outcomeReason: 'Normalized document stream failed integrity or delivery checks.', updatedAt: now } });
    await tx.printAuthorization.updateMany({ where: { jobId: input.jobId, shopId: input.shopId, status: 'consumed' }, data: { status: 'revoked', revokedAt: now } });
    if (result.count) await tx.activityLog.create({ data: { actorId: input.actorId, action: 'browser_print_preview_failed', details: input.jobId, ip: '' } });
  });
}

export async function expirePrintSessions(db: PrismaClient, now = new Date()) {
  return db.$transaction(async (tx) => {
    const expired = await tx.printAuthorization.findMany({ where: { status: { in: ['issued', 'consumed'] }, expiresAt: { lte: now } }, select: { id: true, jobId: true, shopId: true } });
    if (!expired.length) return 0;
    await tx.printAuthorization.updateMany({ where: { id: { in: expired.map((item) => item.id) }, status: { in: ['issued', 'consumed'] } }, data: { status: 'expired' } });
    await tx.printJob.updateMany({ where: { id: { in: expired.map((item) => item.jobId) }, status: { in: ['authorized', 'previewed', 'awaiting_shopkeeper_confirmation'] } }, data: { status: 'expired', outcomeReason: 'Print authorization expired.' } });
    return expired.length;
  });
}
