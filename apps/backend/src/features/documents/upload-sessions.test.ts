import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterEach, expect, it, vi } from 'vitest';
import {
  consumeUploadSession,
  expireUploadSessions,
  issueUploadSession,
  MAX_ACTIVE_UPLOADS_PER_SHOP,
  MAX_UPLOAD_BYTES,
  UPLOAD_SESSION_TTL_MS,
  validateUploadMetadata,
} from './upload-sessions.js';

const shopId = 'shop-1';
const orderId = '00000000-0000-4000-8000-000000000001';
const shopCode = 'CAFE-AAAAAAAAAAAAAAAA';
const sessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const now = new Date('2026-12-28T00:00:00.000Z');
const shop = {
  id: shopId,
  status: 'trial' as const,
  trialEndsAt: new Date('2027-01-28T00:00:00.000Z'),
  accessEndsAt: null,
  accepting: true,
};

function mockDatabase(options: { orderExists?: boolean; orderCount?: number; activeShopCount?: number } = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    shop: { findUnique: vi.fn().mockResolvedValue(shop) },
    printOrder: {
      findFirst: vi.fn().mockResolvedValue(options.orderExists === false ? null : { id: orderId }),
    },
    uploadSession: {
      count: vi
        .fn()
        .mockResolvedValueOnce(options.orderCount ?? 0)
        .mockResolvedValueOnce(options.activeShopCount ?? 0),
      create: vi.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id: sessionId,
          orderId,
          shopId,
          expectedBytes: data.expectedBytes,
          expiresAt: data.expiresAt,
        }),
      ),
    },
  };
  const db = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    uploadSession: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirst: vi.fn().mockResolvedValue({ id: sessionId, orderId, shopId }),
    },
  } as unknown as PrismaClient;
  return { db, tx };
}

it('validates metadata limits before issuing one file for an order', () => {
  expect(validateUploadMetadata({ fileName: 'scan.pdf', contentType: 'application/pdf', expectedBytes: 10 })).toEqual({
    extension: '.pdf',
    declaredContentType: 'application/pdf',
  });
  expect(() => validateUploadMetadata({ fileName: '../scan.pdf', expectedBytes: 10 })).toThrow();
  expect(() => validateUploadMetadata({ fileName: 'scan.exe', expectedBytes: 10 })).toThrow();
  expect(() => validateUploadMetadata({ fileName: 'scan.pdf', expectedBytes: MAX_UPLOAD_BYTES + 1 })).toThrow();
  expect(() => validateUploadMetadata({ fileName: 'scan.pdf', expectedBytes: 1, contentType: 'image/png' })).toThrow();
});
it('persists only a SHA-256 token hash, resolves the shop code and expires the credential', async () => {
  const { db, tx } = mockDatabase();
  const result = await issueUploadSession(db, {
    shopCode: shopCode.toLowerCase(),
    orderId,
    fileName: 'scan.pdf',
    contentType: 'application/pdf',
    expectedBytes: 42,
    printOptions: { copies: 1 },
  }, now);
  const data = tx.uploadSession.create.mock.calls[0]![0].data;
  expect(result.uploadToken).toMatch(/^[a-f0-9]{64}$/);
  expect(data.tokenHash).toBe(createHash('sha256').update(result.uploadToken).digest('hex'));
  expect(data.tokenHash).not.toBe(result.uploadToken);
  expect(data.expectedBytes).toBe(42n);
  expect(data.objectKey).toMatch(new RegExp(`^documents/${orderId}/[a-f0-9-]{36}$`));
  expect(data.expiresAt.getTime()).toBe(now.getTime() + UPLOAD_SESSION_TTL_MS);
  expect(tx.shop.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { code: shopCode } }));
  expect(tx.printOrder.findFirst).toHaveBeenCalledWith({ where: { id: orderId, shopId }, select: { id: true } });
  expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
});

it('denies cross-shop order lookup, a second file for one order and excess shop concurrency', async () => {
  const wrongOrder = mockDatabase({ orderExists: false });
  await expect(issueUploadSession(wrongOrder.db, {
    shopCode, orderId, fileName: 'scan.pdf', expectedBytes: 42, printOptions: {},
  }, now)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });

  const orderLimit = mockDatabase({ orderCount: 1 });
  await expect(issueUploadSession(orderLimit.db, {
    shopCode, orderId, fileName: 'scan.pdf', expectedBytes: 42, printOptions: {},
  }, now)).rejects.toMatchObject({ code: 'ORDER_FILE_LIMIT' });

  const shopLimit = mockDatabase({ activeShopCount: MAX_ACTIVE_UPLOADS_PER_SHOP });
  await expect(issueUploadSession(shopLimit.db, {
    shopCode, orderId, fileName: 'scan.pdf', expectedBytes: 42, printOptions: {},
  }, now)).rejects.toMatchObject({ code: 'SHOP_UPLOAD_LIMIT' });
});

it('atomically consumes a credential once and binds it to the resolved shop', async () => {
  const { db } = mockDatabase();
  const uploadToken = 'a'.repeat(64);
  await expect(consumeUploadSession(db, { sessionId, shopId, uploadToken }, now)).resolves.toMatchObject({ id: sessionId });
  const update = vi.mocked(db.uploadSession.updateMany).mock.calls[0]![0];
  expect(update.where).toMatchObject({ id: sessionId, shopId, status: 'issued', consumedAt: null });
  expect(update.where?.tokenHash).toBe(createHash('sha256').update(uploadToken).digest('hex'));
  expect(update.data).toMatchObject({ status: 'receiving', startedAt: now, consumedAt: now });

  vi.mocked(db.uploadSession.updateMany).mockResolvedValueOnce({ count: 0 });
  await expect(consumeUploadSession(db, { sessionId, shopId: 'other-shop', uploadToken }, now)).resolves.toBeUndefined();
  await expect(consumeUploadSession(db, { sessionId, shopId, uploadToken: 'bad-token' }, now)).resolves.toBeUndefined();
});

it('expires issued and receiving sessions without promoting or deleting their metadata', async () => {
  const { db } = mockDatabase();
  await expireUploadSessions(db, now);
  expect(db.uploadSession.updateMany).toHaveBeenCalledWith({
    where: { status: { in: ['issued', 'receiving'] }, expiresAt: { lte: now } },
    data: { status: 'expired' },
  });
});
