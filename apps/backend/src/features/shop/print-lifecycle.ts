import type { PrismaClient } from '@prisma/client';
import { expirePrintSessions } from './browser-print.js';

export function startPrintLifecycle(db: PrismaClient | undefined) {
  if (!db) return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void expirePrintSessions(db).catch(() => undefined).finally(() => { running = false; });
  };
  const timer = setInterval(tick, 30_000);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
