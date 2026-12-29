import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { integrationDatabaseUrl } from '../../db/integration-database.js';
import { consumeUploadSession, expireUploadSessions, issueUploadSession } from './upload-sessions.js';

const url = integrationDatabaseUrl(process.env.TEST_DATABASE_URL);
const db = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
const shopIds: string[] = [];

async function makeShop() {
  const code = `CAFE-${randomBytes(8).toString('hex').toUpperCase()}`;
  const shop = await db!.shop.create({
    data: { code, name: 'Upload integration ' + code.slice(-6), status: 'trial', trialEndsAt: new Date(Date.now() + 86_400_000) },
    select: { id: true, code: true },
  });
  const order = await db!.printOrder.create({
    data: { shopId: shop.id, amountPaise: 0 },
    select: { id: true },
  });
  shopIds.push(shop.id);
  return { shop, order };
}

async function issue(shopCode: string, orderId: string) {
  return issueUploadSession(db!, {
    shopCode,
    orderId,
    fileName: 'receipt.pdf',
    contentType: 'application/pdf',
    expectedBytes: 1024,
    printOptions: { paper: 'A4', copies: 1 },
  });
}

afterEach(async () => {
  if (shopIds.length) {
    await db!.uploadSession.deleteMany({ where: { shopId: { in: shopIds } } });
    await db!.printOrder.deleteMany({ where: { shopId: { in: shopIds } } });
    await db!.shop.deleteMany({ where: { id: { in: shopIds } } });
  }
  shopIds.length = 0;
});
afterAll(async () => db?.$disconnect());

describe.skipIf(!db)('persisted customer upload sessions', () => {
  it('persists an unguessable credential only as a hash and consumes it exactly once', async () => {
    const { shop, order } = await makeShop();
    const issued = await issue(shop.code, order.id);
    const persisted = await db!.uploadSession.findUniqueOrThrow({ where: { id: issued.id } });
    expect(persisted.tokenHash).toBeTruthy();
    expect(persisted.tokenHash).not.toBe(issued.uploadToken);
    expect(persisted.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const consumed = await consumeUploadSession(db!, {
      sessionId: issued.id,
      shopId: shop.id,
      uploadToken: issued.uploadToken,
    });
    expect(consumed).toMatchObject({ id: issued.id, shopId: shop.id, orderId: order.id });
    await expect(consumeUploadSession(db!, {
      sessionId: issued.id,
      shopId: shop.id,
      uploadToken: issued.uploadToken,
    })).resolves.toBeUndefined();
    expect((await db!.uploadSession.findUniqueOrThrow({ where: { id: issued.id } })).status).toBe('receiving');
  });

  it('serializes shop upload limits and denies an order belonging to another shop', async () => {
    const first = await makeShop();
    const other = await makeShop();
    await expect(issue(other.shop.code, first.order.id)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });

    await issue(first.shop.code, first.order.id);
    const secondOrder = await db!.printOrder.create({ data: { shopId: first.shop.id, amountPaise: 0 }, select: { id: true } });
    await issue(first.shop.code, secondOrder.id);
    const thirdOrder = await db!.printOrder.create({ data: { shopId: first.shop.id, amountPaise: 0 }, select: { id: true } });
    await issue(first.shop.code, thirdOrder.id);
    const fourthOrder = await db!.printOrder.create({ data: { shopId: first.shop.id, amountPaise: 0 }, select: { id: true } });
    await expect(issue(first.shop.code, fourthOrder.id)).rejects.toMatchObject({ code: 'SHOP_UPLOAD_LIMIT' });
  });

  it('expires outstanding sessions without changing them into printable files', async () => {
    const { shop, order } = await makeShop();
    const issued = await issue(shop.code, order.id);
    await db!.uploadSession.update({ where: { id: issued.id }, data: { expiresAt: new Date(Date.now() - 1) } });
    await expect(consumeUploadSession(db!, {
      sessionId: issued.id,
      shopId: shop.id,
      uploadToken: issued.uploadToken,
    })).resolves.toBeUndefined();
    await expireUploadSessions(db!);
    expect((await db!.uploadSession.findUniqueOrThrow({ where: { id: issued.id } })).status).toBe('expired');
  });
});
