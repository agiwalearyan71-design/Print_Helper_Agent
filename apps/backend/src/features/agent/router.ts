import { Router } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';
import { effectiveStatus } from '../admin/dashboard.js';
export const hashAgentKey = (key: string) => createHash('sha256').update(key).digest('hex');
export function newAgentKey() {
  return 'rn_agent_' + randomBytes(32).toString('hex');
}
export function agentRouter(db?: PrismaClient) {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.get('Origin') || req.get('Cookie'))
      return next(
        new HttpError(403, 'AGENT_ONLY', 'Agent requests cannot use browser credentials'),
      );
    next();
  });
  router.post('/heartbeat', async (req, res) => {
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) > 0)
      throw new HttpError(400, 'INVALID_INPUT', 'No body expected');
    const key = req.get('Authorization')?.match(/^Bearer (rn_agent_[a-f0-9]{64})$/)?.[1];
    if (!key) throw new HttpError(401, 'UNAUTHENTICATED', 'Agent key required');
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Agent service unavailable');
    const d = await db.device.findUnique({
      where: { keyHash: hashAgentKey(key) },
      include: { shop: true },
    });
    if (
      !d ||
      d.status !== 'active' ||
      !['trial', 'active'].includes(effectiveStatus(d.shop, new Date()))
    )
      throw new HttpError(403, 'FORBIDDEN', 'Agent access unavailable');
    const updated = await db.device.updateMany({
      where: {
        id: d.id,
        status: 'active',
        shop: {
          OR: [
            {
              status: 'active',
              OR: [{ accessEndsAt: null }, { accessEndsAt: { gt: new Date() } }],
            },
            { status: 'trial', trialEndsAt: { gt: new Date() } },
          ],
        },
      },
      data: { lastSeen: new Date(), ip: req.ip ?? '' },
    });
    if (!updated.count) throw new HttpError(403, 'FORBIDDEN', 'Agent access unavailable');
    res.json({
      status: 'online',
      deviceId: d.id,
      shopCode: d.shop.code,
      accepting: d.shop.accepting,
    });
  });
  return router;
}
