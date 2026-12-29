import type { PrismaClient } from '@prisma/client';
import { expirePaymentAttempts } from './payments.js';

export function startPaymentLifecycle(db: PrismaClient | undefined) {
  if (!db) return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void expirePaymentAttempts(db).catch(() => undefined).finally(() => { running = false; });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
