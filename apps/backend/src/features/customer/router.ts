import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';
import { effectiveStatus } from '../admin/dashboard.js';
export function publicShopRouter(db?: PrismaClient) {
  const router = Router();
  router.get('/shops/:code', async (req, res) => {
    const code = req.params.code.trim().toUpperCase();
    if (!/^CAFE-[A-F0-9]{16}$/.test(code)) throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Shop service unavailable');
    const shop = await db.shop.findUnique({
      where: { code },
      select: { name: true, code: true, status: true, trialEndsAt: true, accepting: true },
    });
    if (!shop || !['trial', 'active'].includes(effectiveStatus(shop, new Date())))
      throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    res.json({ name: shop.name, code: shop.code, accepting: shop.accepting });
  });
  return router;
}
