import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { Config } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { effectiveStatus } from '../admin/dashboard.js';
import { generateShopQr } from './qr.js';
export function publicShopRouter(db?: PrismaClient, config?: Config) {
  const router = Router();
  router.get('/shops/:code', async (req, res) => {
    const code = req.params.code.trim().toUpperCase();
    if (!/^CAFE-[A-F0-9]{16}$/.test(code)) throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Shop service unavailable');
    const shop = await db.shop.findUnique({
      where: { code },
      select: {
        name: true,
        code: true,
        status: true,
        trialEndsAt: true,
        accessEndsAt: true,
        accepting: true,
      },
    });
    if (!shop || !['trial', 'active'].includes(effectiveStatus(shop, new Date())))
      throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    res.json({ name: shop.name, code: shop.code, accepting: shop.accepting });
  });
  router.get('/shops/:code/qr', async (req, res) => {
    const code = req.params.code.trim().toUpperCase();
    if (!/^CAFE-[A-F0-9]{16}$/.test(code)) throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    if (!db || !config)
      throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Shop service unavailable');
    const shop = await db.shop.findUnique({
      where: { code },
      select: { code: true, status: true, trialEndsAt: true, accessEndsAt: true },
    });
    if (!shop || !['trial', 'active'].includes(effectiveStatus(shop, new Date())))
      throw new HttpError(404, 'NOT_FOUND', 'Shop not found');
    res.json(await generateShopQr(shop.code, config.APP_ORIGIN));
  });
  return router;
}
