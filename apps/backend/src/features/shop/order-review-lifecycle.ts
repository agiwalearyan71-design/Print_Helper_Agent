import type { PrismaClient } from '@prisma/client';
import { expirePendingOrders } from './order-review.js';

export function startOrderReviewLifecycle(db: PrismaClient | undefined) {
  if (!db) return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void expirePendingOrders(db).catch(() => undefined).finally(() => { running = false; });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
