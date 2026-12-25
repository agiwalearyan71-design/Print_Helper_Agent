import type { PrismaClient } from '@prisma/client';
import { enqueueEmail } from './outbox.js';

export async function processSubscriptionLifecycle(db: PrismaClient, now = new Date()) {
  await db.$transaction(async (tx) => {
    const expiring = await tx.subscription.findMany({
      where: { status: 'active', endsAt: { gt: now, lte: new Date(now.getTime() + 7 * 86400000) } },
      include: { shop: { include: { profile: true, users: { where: { role: 'cafe_owner', enabled: true }, orderBy: { createdAt: 'asc' }, take: 1, select: { email: true } } } } },
      take: 200,
    });
    for (const subscription of expiring) {
      const recipient = subscription.shop.profile?.contactEmail || subscription.shop.users[0]?.email;
      await enqueueEmail(tx, `subscription:${subscription.id}:expiry-reminder:7d`, recipient, {
        type: 'subscription_expiry_reminder', shopName: subscription.shop.name, plan: subscription.plan, endsAt: subscription.endsAt.toISOString(),
      });
    }
    const expired = await tx.subscription.findMany({
      where: { status: 'active', endsAt: { lte: now } },
      include: { shop: { include: { profile: true, users: { where: { role: 'cafe_owner', enabled: true }, orderBy: { createdAt: 'asc' }, take: 1, select: { email: true } } } } },
      take: 200,
    });
    for (const subscription of expired) {
      const updated = await tx.subscription.updateMany({ where: { id: subscription.id, status: 'active' }, data: { status: 'expired' } });
      if (!updated.count) continue;
      await tx.shop.updateMany({ where: { id: subscription.shopId, accessEndsAt: subscription.endsAt }, data: { status: 'expired', accepting: false } });
      await enqueueEmail(tx, `subscription:${subscription.id}:expired`, subscription.shop.profile?.contactEmail || subscription.shop.users[0]?.email, {
        type: 'subscription_expired', shopName: subscription.shop.name, plan: subscription.plan, endsAt: subscription.endsAt.toISOString(),
      });
    }
  });
}

export function startSubscriptionLifecycle(db: PrismaClient | undefined) {
  if (!db) return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void processSubscriptionLifecycle(db).catch(() => undefined).finally(() => { running = false; });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
