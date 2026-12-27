import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith('_test'))
  throw new Error('Use a disposable database ending in _test');
const db = url ? new PrismaClient({ datasourceUrl: url }) : null;
afterAll(async () => {
  await db?.$disconnect();
});
describe.skipIf(!db)('PostgreSQL migration integration', () => {
  it('enforces role and shop consistency', async () => {
    await expect(
      db!.user.create({
        data: { username: randomUUID(), passwordHash: 'test-hash', role: 'cafe_owner' },
      }),
    ).rejects.toThrow();
  });
  it('persists a shop and owner with unique username', async () => {
    const name = randomUUID();
    const shop = await db!.shop.create({
      data: { name, code: name, trialEndsAt: new Date(Date.now() + 86400000) },
    });
    try {
      const user = await db!.user.create({
        data: { username: name, passwordHash: 'test-hash', role: 'cafe_owner', shopId: shop.id },
      });
      expect(user.shopId).toBe(shop.id);
      await expect(
        db!.user.create({
          data: { username: name, passwordHash: 'test-hash', role: 'cafe_owner', shopId: shop.id },
        }),
      ).rejects.toThrow();
    } finally {
      await db!.user.deleteMany({ where: { shopId: shop.id } });
      await db!.shop.delete({ where: { id: shop.id } });
    }
  });
});
