import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Request, Response } from 'express';
import { HttpError } from '../../middleware/errors.js';
import type { Config } from '../../config/env.js';
const TTL_MS = 12 * 60 * 60 * 1000;
const cookieName = 'rn_session';
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export function cookieToken(req: Request) {
  const entry =
    req.headers.cookie
      ?.split(';')
      .map((s) => s.trim())
      .filter((s) => s.startsWith(cookieName + '=')) ?? [];
  if (entry.length !== 1) return undefined;
  const token = entry[0]!.slice(cookieName.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : undefined;
}
const cookieOptions = (config: Config) => ({
  httpOnly: true,
  secure: config.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: '/',
});
export async function newSession(
  db: PrismaClient,
  userId: string,
  req: Request,
  res: Response,
  config: Config,
) {
  const token = randomBytes(32).toString('hex');
  const previous = cookieToken(req);
  await db.$transaction(async (tx) => {
    if (previous)
      await tx.session.updateMany({
        where: { tokenHash: tokenHash(previous), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    await tx.session.create({
      data: {
        userId,
        tokenHash: tokenHash(token),
        device: (req.get('User-Agent') ?? 'Unknown').slice(0, 200),
        ip: req.ip ?? '',
        expiresAt: new Date(Date.now() + TTL_MS),
      },
    });
  });
  res.cookie(cookieName, token, { ...cookieOptions(config), maxAge: TTL_MS });
}
export async function revokeSession(db: PrismaClient, req: Request, res: Response, config: Config) {
  const token = cookieToken(req);
  if (token)
    await db.session.updateMany({
      where: { tokenHash: tokenHash(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  res.clearCookie(cookieName, cookieOptions(config));
}
export async function requireSession(db: PrismaClient | undefined, req: Request) {
  const token = cookieToken(req);
  if (!token) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in required');
  if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
  const session = await db.session.findUnique({
    where: { tokenHash: tokenHash(token) },
    include: { user: { include: { shop: true } } },
  });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.enabled)
    throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in required');
  const user = session.user;
  if (
    user.role === 'cafe_owner' &&
    (!user.shop ||
      ['suspended', 'expired'].includes(user.shop.status) ||
      (user.shop.status === 'trial' && user.shop.trialEndsAt <= new Date()))
  )
    throw new HttpError(403, 'SHOP_INACTIVE', 'Shop access unavailable');
  // Avoid one database write for every API call.
  if (Date.now() - session.lastSeen.getTime() > 60_000)
    await db.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { lastSeen: new Date() },
    });
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    shopId: user.shopId,
    sessionId: session.id,
  };
}
export async function requireAdmin(db: PrismaClient | undefined, req: Request) {
  const user = await requireSession(db, req);
  if (user.role !== 'super_admin')
    throw new HttpError(403, 'FORBIDDEN', 'Super administrator access required');
  return user;
}
