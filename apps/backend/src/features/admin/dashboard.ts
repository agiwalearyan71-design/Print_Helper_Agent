import type { PrismaClient, Shop } from '@prisma/client';
const day = 86400000;
export const effectiveStatus = (
  shop: Pick<Shop, 'status' | 'trialEndsAt' | 'accessEndsAt'>,
  now: Date,
) =>
  (shop.status === 'trial' && shop.trialEndsAt <= now) ||
  (shop.status === 'active' && shop.accessEndsAt !== null && shop.accessEndsAt <= now)
    ? 'expired'
    : shop.status;
export async function dashboard(db: PrismaClient) {
  const now = new Date(),
    since = new Date(now.getTime() - 30 * day);
  // Read-only transaction with a stable snapshot. List endpoints get full pagination in a later phase.
  return db.$transaction(
    async (tx) => {
      const [shops, sessions, devices, subs, logs, orderGroups, orderCount, paid, files, dbSize] =
        await Promise.all([
          tx.shop.findMany({
            orderBy: { createdAt: 'desc' },
            include: {
              users: {
                where: { role: 'cafe_owner' },
                select: { username: true },
                orderBy: { createdAt: 'asc' },
                take: 1,
              },
            },
            take: 1000,
          }),
          tx.session.findMany({
            where: { revokedAt: null, expiresAt: { gt: now }, user: { enabled: true } },
            include: { user: { include: { shop: true } } },
            orderBy: { lastSeen: 'desc' },
            take: 1000,
          }),
          tx.device.findMany({
            include: { shop: true },
            orderBy: { createdAt: 'desc' },
            take: 1000,
          }),
          tx.subscription.findMany({
            include: { shop: true },
            orderBy: { startsAt: 'desc' },
            take: 1000,
          }),
          tx.activityLog.findMany({
            include: { actor: { select: { username: true } } },
            orderBy: { createdAt: 'desc' },
            take: 500,
          }),
          tx.printOrder.groupBy({ by: ['shopId'], _count: { _all: true } }),
          tx.printOrder.count({ where: { createdAt: { gte: since } } }),
          tx.printOrder.aggregate({
            where: { paidAt: { gte: since } },
            _sum: { amountPaise: true },
          }),
          tx.$queryRaw<
            Array<{ shopId: string; status: string; count: bigint; bytes: bigint }>
          >`SELECT o."shopId", f.status::text AS status, COUNT(*)::bigint AS count, COALESCE(SUM(f.bytes),0)::bigint AS bytes FROM "PrintFile" f JOIN "PrintOrder" o ON o.id=f."orderId" GROUP BY o."shopId",f.status`,
          tx.$queryRaw<
            Array<{ size: string }>
          >`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`,
        ]);
      const orders = new Map(orderGroups.map((g) => [g.shopId, g._count._all]));
      const shopFiles = (id: string) => files.filter((f) => f.shopId === id);
      const total = (status: string, id?: string) =>
        files
          .filter((f) => f.status === status && (!id || f.shopId === id))
          .reduce((s, f) => s + Number(f.count), 0);
      const bytes = (id?: string) =>
        files
          .filter((f) => f.status !== 'deleted' && (!id || f.shopId === id))
          .reduce((s, f) => s + Number(f.bytes), 0);
      const mapped = shops.map((s) => ({
        id: s.id,
        name: s.name,
        code: s.code,
        owner: s.users[0]?.username ?? '—',
        status: effectiveStatus(s, now),
        trialDays: Math.max(0, Math.ceil((s.trialEndsAt.getTime() - now.getTime()) / day)),
        orders: orders.get(s.id) ?? 0,
        storageBytes: bytes(s.id),
        accepting: s.accepting && ['active', 'trial'].includes(effectiveStatus(s, now)),
      }));
      const activeSessions = sessions.filter(
        (s) =>
          s.user.role === 'super_admin' ||
          (s.user.shop && ['trial', 'active'].includes(effectiveStatus(s.user.shop, now))),
      );
      return {
        summary: {
          totalShops: shops.length,
          activeShops: mapped.filter((s) => s.status === 'active').length,
          activeTrials: mapped.filter((s) => s.status === 'trial').length,
          suspended: mapped.filter((s) => s.status === 'suspended').length,
          orders30d: orderCount,
          paidRevenuePaise: paid._sum.amountPaise ?? 0,
        },
        shops: mapped,
        sessions: activeSessions.map((s) => ({
          id: s.id,
          username: s.user.username,
          role: s.user.role,
          shop: s.user.shop?.name ?? 'Platform',
          device: s.device,
          ip: s.ip,
          lastSeen: s.lastSeen.toISOString(),
        })),
        devices: devices.map((d) => ({
          id: d.id,
          shop: d.shop.name,
          name: d.name,
          keyPrefix: d.keyPrefix,
          status: d.status,
          lastSeen: d.lastSeen?.toISOString() ?? null,
          ip: d.ip,
        })),
        storage: shops.map((s) => ({
          shop: s.name,
          code: s.code,
          orders: orders.get(s.id) ?? 0,
          activeFiles: shopFiles(s.id)
            .filter((f) => f.status !== 'deleted')
            .reduce((a, f) => a + Number(f.count), 0),
          failedFiles: total('failed', s.id),
          bytes: bytes(s.id),
          sessions: activeSessions.filter((x) => x.user.shopId === s.id).length,
          devices: devices.filter((d) => d.shopId === s.id && d.status === 'active').length,
        })),
        subscriptions: subs.map((s) => ({
          id: s.id,
          shop: s.shop.name,
          plan: s.plan,
          status: s.status === 'active' && s.endsAt <= now ? 'expired' : s.status,
          pricePaise: s.pricePaise,
          features: s.features,
          assignedAt: s.assignedAt.toISOString(),
          starts: s.startsAt.toISOString(),
          ends: s.endsAt.toISOString(),
        })),
        logs: logs.map((l) => ({
          id: l.id,
          time: l.createdAt.toISOString(),
          actor: l.actor.username,
          action: l.action,
          details: l.details,
          ip: l.ip,
        })),
        health: {
          databaseSize: dbSize[0]?.size ?? 'Unavailable',
          objectStorage: 'Not configured',
          uploaded: total('uploaded'),
          deleted: total('deleted'),
          pending: total('pending'),
          failed: total('failed'),
          activeBytes: bytes(),
        },
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}
