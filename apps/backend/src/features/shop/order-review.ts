import type { PrismaClient } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';

const allowedTypes = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);
const reasonValue = (value: string) => value.trim();

export type ReviewFileFacts = {
  status: string;
  securityStatus: string;
  securityCheckedAt: Date | null;
  detectedContentType: string | null;
  sha256: string | null;
  normalizedKey: string | null;
  pageCount: number | null;
  failureCode: string | null;
};
export type ReviewOrderFacts = {
  status: string;
  reviewStatus: string;
  expiresAt: Date | null;
  files: ReviewFileFacts[];
};

export function reviewBlockReason(order: ReviewOrderFacts, now = new Date()) {
  if (order.status !== 'pending') return 'ORDER_NOT_PENDING';
  if (order.reviewStatus !== 'pending') return 'ORDER_ALREADY_REVIEWED';
  if (order.expiresAt && order.expiresAt <= now) return 'ORDER_EXPIRED';
  if (!order.files.length) return 'DOCUMENT_NOT_READY';
  if (order.files.some((file) => file.status !== 'uploaded')) return 'DOCUMENT_NOT_READY';
  if (order.files.some((file) => file.securityStatus !== 'passed')) return 'SECURITY_NOT_PASSED';
  if (
    order.files.some(
      (file) =>
        !file.securityCheckedAt ||
        !file.detectedContentType ||
        !allowedTypes.has(file.detectedContentType) ||
        !file.sha256 ||
        !/^[a-f0-9]{64}$/i.test(file.sha256) ||
        !file.normalizedKey ||
        file.failureCode !== null,
    )
  )
    return 'SECURITY_EVIDENCE_INCOMPLETE';
  if (order.files.some((file) => !Number.isSafeInteger(file.pageCount) || (file.pageCount ?? 0) < 1))
    return 'DOCUMENT_VALIDATION_INCOMPLETE';
  return undefined;
}

function checkedReason(reason: string) {
  const value = reasonValue(reason);
  if (!value || value.length > 500)
    throw new HttpError(400, 'INVALID_REVIEW_REASON', 'Enter a review reason from 1 to 500 characters.');
  return value;
}

function checkedExpectedAt(value: Date) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new HttpError(400, 'INVALID_ORDER_VERSION', 'Refresh the order before reviewing it.');
}

async function lockOrder(
  tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0],
  orderId: string,
  shopId: string,
) {
  await tx.$queryRaw`SELECT id FROM "PrintOrder" WHERE id=${orderId} AND "shopId"=${shopId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "PrintFile" WHERE "orderId"=${orderId} ORDER BY id FOR UPDATE`;
}

export async function acceptOrderReview(
  db: PrismaClient,
  input: { orderId: string; shopId: string; actorId: string; expectedUpdatedAt: Date; reason: string; ip?: string },
  now = new Date(),
) {
  checkedExpectedAt(input.expectedUpdatedAt);
  const reason = checkedReason(input.reason);
  return db.$transaction(async (tx) => {
    await lockOrder(tx, input.orderId, input.shopId);
    const order = await tx.printOrder.findFirst({
      where: { id: input.orderId, shopId: input.shopId },
      include: {
        files: {
          select: {
            status: true,
            securityStatus: true,
            securityCheckedAt: true,
            detectedContentType: true,
            sha256: true,
            normalizedKey: true,
            pageCount: true,
            failureCode: true,
          },
        },
      },
    });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.updatedAt.getTime() !== input.expectedUpdatedAt.getTime())
      throw new HttpError(409, 'ORDER_CHANGED', 'This order changed. Refresh it before reviewing.');
    const blocked = reviewBlockReason(order, now);
    if (blocked) throw new HttpError(409, blocked, 'This order is not eligible for approval.');
    const updated = await tx.printOrder.updateMany({
      where: {
        id: input.orderId,
        shopId: input.shopId,
        status: 'pending',
        reviewStatus: 'pending',
        updatedAt: input.expectedUpdatedAt,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: {
        reviewStatus: 'accepted',
        reviewedAt: now,
        reviewedById: input.actorId,
        reviewReason: reason,
        updatedAt: now,
      },
    });
    if (updated.count !== 1)
      throw new HttpError(409, 'ORDER_CHANGED', 'This order changed. Refresh it before reviewing.');
    await tx.activityLog.create({
      data: {
        actorId: input.actorId,
        action: 'order_review_accepted',
        details: `${input.orderId}: ${reason}`,
        ip: (input.ip ?? '').slice(0, 100),
      },
    });
    return { orderId: input.orderId, reviewStatus: 'accepted' as const, reviewedAt: now, reviewedById: input.actorId, reviewReason: reason };
  });
}

export async function rejectOrderReview(
  db: PrismaClient,
  input: { orderId: string; shopId: string; actorId: string; expectedUpdatedAt: Date; reason: string; ip?: string },
  now = new Date(),
) {
  checkedExpectedAt(input.expectedUpdatedAt);
  const reason = checkedReason(input.reason);
  return db.$transaction(async (tx) => {
    await lockOrder(tx, input.orderId, input.shopId);
    const order = await tx.printOrder.findFirst({
      where: { id: input.orderId, shopId: input.shopId },
      select: { id: true, status: true, reviewStatus: true, expiresAt: true, updatedAt: true },
    });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.updatedAt.getTime() !== input.expectedUpdatedAt.getTime())
      throw new HttpError(409, 'ORDER_CHANGED', 'This order changed. Refresh it before reviewing.');
    if (order.status !== 'pending' || order.reviewStatus !== 'pending')
      throw new HttpError(409, 'ORDER_NOT_PENDING', 'This order is no longer awaiting review.');
    if (order.expiresAt && order.expiresAt <= now)
      throw new HttpError(409, 'ORDER_EXPIRED', 'This order has expired.');
    const updated = await tx.printOrder.updateMany({
      where: {
        id: input.orderId,
        shopId: input.shopId,
        status: 'pending',
        reviewStatus: 'pending',
        updatedAt: input.expectedUpdatedAt,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: {
        reviewStatus: 'rejected',
        reviewedAt: now,
        reviewedById: input.actorId,
        reviewReason: reason,
        updatedAt: now,
      },
    });
    if (updated.count !== 1)
      throw new HttpError(409, 'ORDER_CHANGED', 'This order changed. Refresh it before reviewing.');
    await tx.activityLog.create({
      data: {
        actorId: input.actorId,
        action: 'order_review_rejected',
        details: `${input.orderId}: ${reason}`,
        ip: (input.ip ?? '').slice(0, 100),
      },
    });
    return { orderId: input.orderId, reviewStatus: 'rejected' as const, reviewedAt: now, reviewedById: input.actorId, reviewReason: reason };
  });
}

export async function cancelShopOrder(
  db: PrismaClient,
  input: { orderId: string; shopId: string; actorId: string; expectedUpdatedAt: Date; reason: string; ip?: string },
  now = new Date(),
) {
  checkedExpectedAt(input.expectedUpdatedAt);
  const reason = checkedReason(input.reason);
  return db.$transaction(async (tx) => {
    await lockOrder(tx, input.orderId, input.shopId);
    const order = await tx.printOrder.findFirst({
      where: { id: input.orderId, shopId: input.shopId },
      select: { id: true, status: true, reviewStatus: true, expiresAt: true, updatedAt: true },
    });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.updatedAt.getTime() !== input.expectedUpdatedAt.getTime())
      throw new HttpError(409, 'ORDER_CHANGED', 'This order changed. Refresh it before cancelling.');
    if (order.status !== 'pending' || !['pending', 'accepted'].includes(order.reviewStatus))
      throw new HttpError(409, 'ORDER_NOT_CANCELLABLE', 'This order can no longer be cancelled.');
    if (order.expiresAt && order.expiresAt <= now)
      throw new HttpError(409, 'ORDER_EXPIRED', 'This order has expired.');
    const updated = await tx.printOrder.updateMany({
      where: {
        id: input.orderId,
        shopId: input.shopId,
        status: 'pending',
        reviewStatus: order.reviewStatus,
        updatedAt: input.expectedUpdatedAt,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: { status: 'cancelled', cancelledAt: now, cancelledById: input.actorId, cancelReason: reason, updatedAt: now },
    });
    if (updated.count !== 1)
      throw new HttpError(409, 'ORDER_CHANGED', 'This order changed. Refresh it before cancelling.');
    await tx.paymentAttempt.updateMany({
      where: { orderId: input.orderId, shopId: input.shopId, status: { in: ['pending', 'submitted', 'verifying'] } },
      data: { status: 'expired', failureCode: 'ORDER_CANCELLED' },
    });
    await tx.printAuthorization.updateMany({
      where: { orderId: input.orderId, shopId: input.shopId, status: { in: ['issued', 'consumed'] } },
      data: { status: 'revoked', revokedAt: now },
    });
    await tx.printJob.updateMany({
      where: { orderId: input.orderId, shopId: input.shopId, status: { in: ['authorized', 'previewed', 'awaiting_shopkeeper_confirmation'] } },
      data: { status: 'cancelled', finishedById: input.actorId, finishedAt: now, outcomeReason: 'Order cancelled by shopkeeper.', updatedAt: now },
    });
    await tx.activityLog.create({
      data: {
        actorId: input.actorId,
        action: 'order_cancelled',
        details: `${input.orderId}: ${reason}`,
        ip: (input.ip ?? '').slice(0, 100),
      },
    });
    return { orderId: input.orderId, status: 'cancelled' as const, cancelledAt: now, cancelledById: input.actorId, cancelReason: reason };
  });
}

export async function expirePendingOrders(db: PrismaClient, now = new Date(), batchSize = 200) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000)
    throw new RangeError('Order expiry batch size must be between 1 and 1000.');
  const candidates = await db.printOrder.findMany({
    where: { status: 'pending', reviewStatus: 'pending', expiresAt: { lte: now } },
    orderBy: { expiresAt: 'asc' },
    take: batchSize,
    select: { id: true },
  });
  if (!candidates.length) return 0;
  const updated = await db.printOrder.updateMany({
    where: {
      id: { in: candidates.map(({ id }) => id) },
      status: 'pending',
      reviewStatus: 'pending',
      expiresAt: { lte: now },
    },
    data: { status: 'expired', expiredAt: now, updatedAt: now },
  });
  return updated.count;
}
