import { Prisma, type PrismaClient } from '@prisma/client';
import type { Config } from '../../config/env.js';
import { renderEmail, sendEmail, type EmailEvent } from './email.js';

type OutboxWriter = Pick<Prisma.TransactionClient, 'emailNotification'>;

export async function enqueueEmail(
  tx: OutboxWriter,
  dedupeKey: string,
  recipient: string | null | undefined,
  event: EmailEvent,
) {
  if (!recipient) return;
  await tx.emailNotification.createMany({
    data: [{ dedupeKey, recipient, event: event as Prisma.InputJsonValue }],
    skipDuplicates: true,
  });
}

const retryDelay = (attempt: number) => Math.min(60 * 60_000, 15_000 * 2 ** Math.min(attempt - 1, 8));

export async function processEmailOutbox(db: PrismaClient, config: Config, now = new Date()) {
  const stale = new Date(now.getTime() - 5 * 60_000);
  const jobs = await db.emailNotification.findMany({
    where: { OR: [{ status: 'pending', nextAttemptAt: { lte: now } }, { status: 'processing', lockedAt: { lt: stale } }] },
    orderBy: { createdAt: 'asc' },
    take: 20,
  });
  for (const job of jobs) {
    const claimed = await db.emailNotification.updateMany({
      where: { id: job.id, OR: [{ status: 'pending', nextAttemptAt: { lte: now } }, { status: 'processing', lockedAt: { lt: stale } }] },
      data: { status: 'processing', lockedAt: now, attempts: { increment: 1 } },
    });
    if (!claimed.count) continue;
    const event = job.event as unknown as EmailEvent;
    if (event.type !== 'registration_admin' && !config.SHOPKEEPER_EMAIL_DELIVERY_ENABLED) {
      await db.emailNotification.update({
        where: { id: job.id },
        data: { status: 'pending', lockedAt: null, nextAttemptAt: new Date(now.getTime() + 24 * 60 * 60_000), lastError: 'Shopkeeper delivery is disabled until a verified sending domain is confirmed' },
      });
      continue;
    }
    try {
      const provider = await sendEmail(config, job.recipient, renderEmail(event));
      await db.emailNotification.update({
        where: { id: job.id },
        data: { status: 'accepted', providerId: provider.providerId, providerAcceptedAt: new Date(), lockedAt: null, lastError: '' },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown email error';
      const attempts = job.attempts + 1;
      await db.emailNotification.update({
        where: { id: job.id },
        data: { status: attempts >= 12 ? 'failed' : 'pending', lockedAt: null, nextAttemptAt: new Date(now.getTime() + retryDelay(attempts)), lastError: message },
      });
    }
  }
}

export function startEmailOutbox(db: PrismaClient | undefined, config: Config) {
  if (!db || !config.RESEND_API_KEY || !config.EMAIL_FROM) return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void processEmailOutbox(db, config).catch(() => undefined).finally(() => { running = false; });
  };
  const timer = setInterval(tick, 5000);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
