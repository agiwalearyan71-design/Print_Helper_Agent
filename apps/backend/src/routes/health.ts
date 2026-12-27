import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
export function healthRouter(db?: PrismaClient) {
  const router = Router();
  router.get('/health/live', (_req, res) => res.json({ status: 'ok' }));
  router.get('/health/ready', async (_req, res) => {
    if (!db) {
      res.status(503).json({ status: 'not_ready', database: 'not_configured' });
      return;
    }
    try {
      // Also checks that the schema exists, not merely that the server accepts connections.
      await db.user.count({ take: 1 });
      res.json({ status: 'ready', database: 'available' });
    } catch {
      res.status(503).json({ status: 'not_ready', database: 'unavailable' });
    }
  });
  return router;
}
