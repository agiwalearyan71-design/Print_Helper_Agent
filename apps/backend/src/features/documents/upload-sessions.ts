import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';
import { effectiveStatus } from '../admin/dashboard.js';
import { createObjectKey } from '../storage/policy.js';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_ACTIVE_UPLOADS_PER_SHOP = 3;
export const UPLOAD_SESSION_TTL_MS = 3 * 60 * 1000;
export const MAX_FILES_PER_ORDER = 1;
const allowedTypes = new Map([
  ['.pdf', 'application/pdf'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
]);

export function validateUploadMetadata(input: {
  fileName: string;
  contentType?: string;
  expectedBytes: number;
}) {
  if (
    input.fileName.length < 1 ||
    input.fileName.length > 180 ||
    /[\u0000-\u001f\u007f/\\]/.test(input.fileName) ||
    input.fileName === '.' ||
    input.fileName === '..'
  )
    throw new HttpError(400, 'INVALID_DOCUMENT_NAME', 'Choose a file with a valid name.');
  const extension = path.extname(input.fileName).toLowerCase();
  const expectedType = allowedTypes.get(extension);
  if (!expectedType)
    throw new HttpError(415, 'UNSUPPORTED_DOCUMENT_TYPE', 'Choose a supported document type.');
  if (
    input.contentType &&
    input.contentType !== 'application/octet-stream' &&
    input.contentType !== expectedType
  )
    throw new HttpError(415, 'DOCUMENT_TYPE_MISMATCH', 'The declared file type does not match its extension.');
  if (
    !Number.isSafeInteger(input.expectedBytes) ||
    input.expectedBytes < 1 ||
    input.expectedBytes > MAX_UPLOAD_BYTES
  )
    throw new HttpError(413, 'DOCUMENT_SIZE_LIMIT', 'The document exceeds the upload size limit.');
  return { extension, declaredContentType: expectedType };
}

export async function issueUploadSession(
  db: PrismaClient,
  input: {
    shopCode: string;
    orderId: string;
    fileName: string;
    contentType?: string;
    expectedBytes: number;
    printOptions: Prisma.InputJsonValue;
  },
  now = new Date(),
) {
  const shopCode = input.shopCode.trim().toUpperCase();
  if (!/^CAFE-[A-F0-9]{16}$/.test(shopCode))
    throw new HttpError(404, 'SHOP_NOT_FOUND', 'Shop not found.');
  const metadata = validateUploadMetadata(input);
  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(now.getTime() + UPLOAD_SESSION_TTL_MS);

  const session = await db.$transaction(async (tx) => {
    const candidate = await tx.shop.findUnique({ where: { code: shopCode }, select: { id: true } });
    if (!candidate) throw new HttpError(404, 'SHOP_UNAVAILABLE', 'This shop is unavailable.');
    await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${candidate.id} FOR UPDATE`;
    const shop = await tx.shop.findUnique({
      where: { id: candidate.id },
      select: { id: true, status: true, trialEndsAt: true, accessEndsAt: true, accepting: true },
    });
    if (!shop || !shop.accepting || !['trial', 'active'].includes(effectiveStatus(shop, now)))
      throw new HttpError(404, 'SHOP_UNAVAILABLE', 'This shop is unavailable.');
    const order = await tx.printOrder.findFirst({
      where: { id: input.orderId, shopId: shop.id },
      select: { id: true },
    });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found for this shop.');

    const [orderSessionCount, activeShopSessions] = await Promise.all([
      tx.uploadSession.count({ where: { orderId: order.id } }),
      tx.uploadSession.count({
        where: {
          shopId: shop.id,
          status: { in: ['issued', 'receiving'] },
          expiresAt: { gt: now },
        },
      }),
    ]);
    if (orderSessionCount >= MAX_FILES_PER_ORDER)
      throw new HttpError(409, 'ORDER_FILE_LIMIT', 'This order already has its allowed upload session.');
    if (activeShopSessions >= MAX_ACTIVE_UPLOADS_PER_SHOP)
      throw new HttpError(429, 'SHOP_UPLOAD_LIMIT', 'This shop is already receiving its maximum number of uploads.');

    return tx.uploadSession.create({
      data: {
        orderId: order.id,
        shopId: shop.id,
        tokenHash,
        // Persist a server-generated canonical key; existing keys are never rewritten.
        objectKey: createObjectKey(order.id),
        expectedBytes: BigInt(input.expectedBytes),
        clientFileName: input.fileName,
        declaredContentType: metadata.declaredContentType,
        printOptions: input.printOptions,
        expiresAt,
      },
      select: { id: true, orderId: true, shopId: true, expectedBytes: true, expiresAt: true },
    });
  });

  return {
    id: session.id,
    orderId: session.orderId,
    shopId: session.shopId,
    expectedBytes: Number(session.expectedBytes),
    expiresAt: session.expiresAt,
    uploadToken: token,
  };
}

/** Atomically consumes a hashed credential once, bound to the QR-resolved shop. */
export async function consumeUploadSession(
  db: PrismaClient,
  input: { sessionId: string; shopId: string; uploadToken: string },
  now = new Date(),
) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input.sessionId) || !/^[a-f0-9]{64}$/.test(input.uploadToken))
    return undefined;
  const tokenHash = createHash('sha256').update(input.uploadToken).digest('hex');
  const consumed = await db.uploadSession.updateMany({
    where: {
      id: input.sessionId,
      shopId: input.shopId,
      tokenHash,
      status: 'issued',
      consumedAt: null,
      expiresAt: { gt: now },
    },
    data: { status: 'receiving', startedAt: now, consumedAt: now },
  });
  if (consumed.count !== 1) return undefined;
  const fetched = await db.uploadSession.findFirst({
    // The credential and expiry were checked atomically above. PostgreSQL stores
    // TIMESTAMP(3), so equality on the caller's Date can differ after precision
    // normalization; the unique session/shop pair plus receiving state is enough.
    where: { id: input.sessionId, shopId: input.shopId, status: 'receiving' },
    select: {
      id: true,
      orderId: true,
      shopId: true,
      expectedBytes: true,
      clientFileName: true,
      declaredContentType: true,
      printOptions: true,
      expiresAt: true,
    },
  });
  return fetched;
}

/** Persist expiry state; expired credentials can never be consumed or revived. */
export async function expireUploadSessions(db: PrismaClient, now = new Date()) {
  return db.uploadSession.updateMany({
    where: { status: { in: ['issued', 'receiving'] }, expiresAt: { lte: now } },
    data: { status: 'expired' },
  });
}
