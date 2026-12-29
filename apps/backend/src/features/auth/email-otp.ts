import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Config } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { EmailProviderError, renderLoginOtpEmail, sendEmail } from '../notifications/email.js';
import { effectiveStatus } from '../admin/dashboard.js';

const CHALLENGE_TTL_MS = 5 * 60_000;
const RESEND_COOLDOWN_MS = 30_000;
const MAX_ATTEMPTS = 5;
const MAX_DAILY_SENDS = 10;
const RATE_WINDOW_MS = 15 * 60_000;
const RATE_LIMIT_CLEANUP_INTERVAL_MS = 60_000;
const RATE_LIMIT_CLEANUP_BATCH_SIZE = 100;
let lastRateLimitCleanupAt = 0;
let rateLimitCleanupInFlight: Promise<void> | undefined;

const keyedHash = (secret: string, value: string) => createHmac('sha256', secret).update(value).digest('hex');
const codeVerifier = (secret: string, challenge: string, code: string) =>
  keyedHash(secret, `login-otp\0${challenge}\0${code}`);
const challengeVerifier = (secret: string, token: string) => keyedHash(secret, `login-challenge\0${token}`);
const equalVerifier = (left: string, right: string) => {
  const a = Buffer.from(left, 'hex'), b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
};
const newCode = () => randomInt(0, 1_000_000).toString().padStart(6, '0');
const newChallengeToken = () => randomBytes(32).toString('base64url');

/** Delete at most one indexed batch of expired buckets; no schema migration is needed. */
export async function cleanupExpiredRateLimits(
  db: PrismaClient,
  now = new Date(),
  batchSize = RATE_LIMIT_CLEANUP_BATCH_SIZE,
) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000)
    throw new RangeError('Rate-limit cleanup batch size must be between 1 and 1000.');
  return db.$transaction(async (tx) => {
    const expired = await tx.authRateLimit.findMany({
      where: { windowExpiresAt: { lte: now } },
      orderBy: { windowExpiresAt: 'asc' },
      take: batchSize,
      select: { keyHash: true },
    });
    if (!expired.length) return 0;
    const deleted = await tx.authRateLimit.deleteMany({
      where: {
        keyHash: { in: expired.map(({ keyHash }) => keyHash) },
        windowExpiresAt: { lte: now },
      },
    });
    return deleted.count;
  });
}

async function cleanupRateLimitsPeriodically(db: PrismaClient) {
  const now = Date.now();
  if (rateLimitCleanupInFlight) return rateLimitCleanupInFlight;
  if (now - lastRateLimitCleanupAt < RATE_LIMIT_CLEANUP_INTERVAL_MS) return;
  lastRateLimitCleanupAt = now;
  rateLimitCleanupInFlight = cleanupExpiredRateLimits(db).then(() => undefined, () => undefined);
  try {
    await rateLimitCleanupInFlight;
  } finally {
    rateLimitCleanupInFlight = undefined;
  }
}

function otpSecret(config: Config) {
  if (!config.SHOPKEEPER_EMAIL_DELIVERY_ENABLED)
    throw new HttpError(503, 'OTP_UNAVAILABLE', 'Email sign-in is unavailable until a verified sending domain is configured. Try again later.');
  if (!config.RESEND_API_KEY) throw new HttpError(503, 'OTP_UNAVAILABLE', 'Email sign-in is temporarily unavailable. Try again later.');
  if (!config.OTP_SECRET) throw new HttpError(503, 'OTP_UNAVAILABLE', 'Email sign-in is temporarily unavailable. Try again later.');
  return config.OTP_SECRET;
}

async function consumeRateLimits(
  db: PrismaClient,
  secret: string,
  checks: Array<{ key: string; maximum: number; windowMs: number }>,
  now = new Date(),
) {
  const counts = await db.$transaction(async (tx) => {
    const result: number[] = [];
    for (const check of checks) {
      const hash = keyedHash(secret, `auth-rate\0${check.key}`);
      const rows = await tx.$queryRaw<Array<{ count: number }>>`
        INSERT INTO "AuthRateLimit" ("keyHash", "count", "windowExpiresAt", "createdAt", "updatedAt")
        VALUES (${hash}, 1, ${new Date(now.getTime() + check.windowMs)}, ${now}, ${now})
        ON CONFLICT ("keyHash") DO UPDATE SET
          "count" = CASE WHEN "AuthRateLimit"."windowExpiresAt" <= ${now} THEN 1 ELSE "AuthRateLimit"."count" + 1 END,
          "windowExpiresAt" = CASE WHEN "AuthRateLimit"."windowExpiresAt" <= ${now} THEN ${new Date(now.getTime() + check.windowMs)} ELSE "AuthRateLimit"."windowExpiresAt" END,
          "updatedAt" = ${now}
        RETURNING "count"
      `;
      result.push(rows[0]?.count ?? check.maximum + 1);
    }
    return result;
  });
  await cleanupRateLimitsPeriodically(db);
  if (counts.some((count, index) => count > checks[index]!.maximum))
    throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again later.');
}

async function audit(db: PrismaClient, userId: string | null, action: Parameters<PrismaClient['authAuditEvent']['create']>[0]['data']['action'], ip: string) {
  await db.authAuditEvent.create({ data: { userId, action, ip: ip.slice(0, 100) } });
}

function assertActiveShopkeeper(user: { enabled: boolean; role: string; shop: { status: string; trialEndsAt: Date; accessEndsAt: Date | null } | null }, now: Date) {
  return user.enabled && user.role === 'cafe_owner' && !!user.shop && ['active', 'trial'].includes(effectiveStatus(user.shop as Parameters<typeof effectiveStatus>[0], now));
}

async function dispatchCode(config: Config, email: string, code: string) {
  try {
    await sendEmail(config, email, renderLoginOtpEmail(code));
  } catch (error) {
    if (error instanceof EmailProviderError && error.status === 429)
      throw new HttpError(503, 'OTP_DELIVERY_LIMIT', 'Email delivery is temporarily rate limited. Try again in a few minutes.');
    throw new HttpError(503, 'OTP_DELIVERY_UNAVAILABLE', 'Could not send a sign-in code. Try again later.');
  }
}

export async function createLoginChallenge(
  db: PrismaClient,
  config: Config,
  user: { id: string; email: string | null; enabled: boolean; role: string; shop: { status: string; trialEndsAt: Date; accessEndsAt: Date | null } | null },
  ip: string,
) {
  const now = new Date();
  if (!assertActiveShopkeeper(user, now) || !user.email)
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
  const secret = otpSecret(config);
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const token = newChallengeToken();
  const code = newCode();
  const hash = challengeVerifier(secret, token);
  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id} FOR UPDATE`;
    const [accountSends, ipSends] = await Promise.all([
      tx.authAuditEvent.count({ where: { userId: user.id, action: { in: ['login_challenge_created', 'login_otp_resend'] }, createdAt: { gte: dayStart } } }),
      tx.authAuditEvent.count({ where: { ip: ip.slice(0, 100), action: { in: ['login_challenge_created', 'login_otp_resend'] }, createdAt: { gte: dayStart } } }),
    ]);
    if (accountSends >= MAX_DAILY_SENDS || ipSends >= 30)
      throw new HttpError(429, 'OTP_DAILY_LIMIT', 'Daily sign-in code limit reached. Try again later.');
    await tx.loginChallenge.updateMany({
      where: { userId: user.id, consumedAt: null, invalidatedAt: null },
      data: { invalidatedAt: now },
    });
    await tx.loginChallenge.create({
      data: { challengeHash: hash, userId: user.id, otpHash: codeVerifier(secret, token, code), expiresAt, lastSentAt: now },
    });
    await tx.authAuditEvent.create({ data: { userId: user.id, action: 'login_challenge_created', ip: ip.slice(0, 100) } });
  });
  try {
    await dispatchCode(config, user.email, code);
    await audit(db, user.id, 'login_otp_sent', ip);
  } catch (error) {
    await db.loginChallenge.updateMany({ where: { challengeHash: hash, consumedAt: null }, data: { invalidatedAt: new Date() } });
    await audit(db, user.id, 'login_otp_delivery_failed', ip);
    throw error;
  }
  return { challengeId: token, expiresInSeconds: 300, resendAfterSeconds: 30 };
}

export async function resendLoginCode(db: PrismaClient, config: Config, token: string, ip: string) {
  const secret = otpSecret(config);
  const hash = challengeVerifier(secret, token);
  const now = new Date();
  const identity = await db.loginChallenge.findUnique({ where: { challengeHash: hash }, select: { userId: true } });
  if (!identity) throw new HttpError(404, 'CHALLENGE_NOT_FOUND', 'Login challenge is no longer active. Start sign-in again.');
  const result = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${identity.userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "LoginChallenge" WHERE "challengeHash"=${hash} FOR UPDATE`;
    const challenge = await tx.loginChallenge.findUnique({ where: { challengeHash: hash }, include: { user: { include: { shop: true } } } });
    if (!challenge || challenge.consumedAt || challenge.invalidatedAt || challenge.expiresAt <= now || !assertActiveShopkeeper(challenge.user, now) || !challenge.user.email)
      return { error: 'invalid' as const };
    const remaining = RESEND_COOLDOWN_MS - (now.getTime() - challenge.lastSentAt.getTime());
    if (remaining > 0) return { error: 'cooldown' as const, seconds: Math.ceil(remaining / 1000) };
    if (challenge.sendCount >= MAX_DAILY_SENDS) return { error: 'daily_limit' as const };
    const dayStart = new Date(now);
    dayStart.setUTCHours(0, 0, 0, 0);
    const [sentToday, ipSentToday] = await Promise.all([
      tx.authAuditEvent.count({ where: { userId: challenge.userId, action: { in: ['login_challenge_created', 'login_otp_resend'] }, createdAt: { gte: dayStart } } }),
      tx.authAuditEvent.count({ where: { ip: ip.slice(0, 100), action: { in: ['login_challenge_created', 'login_otp_resend'] }, createdAt: { gte: dayStart } } }),
    ]);
    if (sentToday >= MAX_DAILY_SENDS || ipSentToday >= 30) return { error: 'daily_limit' as const };
    const code = newCode();
    await tx.loginChallenge.update({ where: { id: challenge.id }, data: { otpHash: codeVerifier(secret, token, code), expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS), sendCount: { increment: 1 }, lastSentAt: now } });
    await tx.authAuditEvent.create({ data: { userId: challenge.userId, action: 'login_otp_resend', ip: ip.slice(0, 100) } });
    return { email: challenge.user.email, userId: challenge.userId, code };
  });
  if ('error' in result) {
    if (result.error === 'cooldown') throw new HttpError(429, 'OTP_RESEND_COOLDOWN', `Please wait ${result.seconds} seconds before requesting another code.`);
    if (result.error === 'daily_limit') throw new HttpError(429, 'OTP_DAILY_LIMIT', 'Daily sign-in code limit reached. Try again tomorrow.');
    throw new HttpError(404, 'CHALLENGE_NOT_FOUND', 'Login challenge is no longer active. Start sign-in again.');
  }
  try {
    await dispatchCode(config, result.email!, result.code);
  } catch (error) {
    await audit(db, result.userId, 'login_otp_delivery_failed', ip);
    throw error;
  }
  return { expiresInSeconds: 300, resendAfterSeconds: 30 };
}

export async function challengeStatus(db: PrismaClient, config: Config, token: string) {
  const hash = challengeVerifier(otpSecret(config), token);
  const challenge = await db.loginChallenge.findUnique({ where: { challengeHash: hash }, select: { expiresAt: true, attempts: true, consumedAt: true, invalidatedAt: true, lastSentAt: true } });
  if (!challenge) throw new HttpError(404, 'CHALLENGE_NOT_FOUND', 'Login challenge not found.');
  const now = Date.now();
  const status = challenge.consumedAt ? 'consumed' : challenge.attempts >= MAX_ATTEMPTS ? 'locked' : challenge.invalidatedAt ? 'invalidated' : challenge.expiresAt.getTime() <= now ? 'expired' : 'pending';
  return { status, expiresInSeconds: status === 'pending' ? Math.max(0, Math.floor((challenge.expiresAt.getTime() - now) / 1000)) : 0, resendAfterSeconds: status === 'pending' ? Math.max(0, Math.ceil((challenge.lastSentAt.getTime() + RESEND_COOLDOWN_MS - now) / 1000)) : 0 };
}

export async function verifyLoginCode(db: PrismaClient, config: Config, token: string, code: string, ip: string) {
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'INVALID_CODE', 'Enter the six-digit sign-in code.');
  const secret = otpSecret(config);
  const hash = challengeVerifier(secret, token);
  const now = new Date();
  const result = await db.$transaction(async (tx) => {
    const identity = await tx.loginChallenge.findUnique({ where: { challengeHash: hash }, select: { userId: true } });
    if (!identity) return { error: 'invalid' as const };
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${identity.userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "LoginChallenge" WHERE "challengeHash"=${hash} FOR UPDATE`;
    const initial = await tx.loginChallenge.findUnique({ where: { challengeHash: hash }, include: { user: { include: { shop: true } } } });
    if (!initial || initial.consumedAt || initial.invalidatedAt || initial.attempts >= MAX_ATTEMPTS)
      return { error: 'invalid' as const };
    if (initial.user.shopId) await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${initial.user.shopId} FOR UPDATE`;
    const challenge = await tx.loginChallenge.findUnique({ where: { challengeHash: hash }, include: { user: { include: { shop: true } } } });
    if (!challenge || challenge.consumedAt || challenge.invalidatedAt || challenge.attempts >= MAX_ATTEMPTS)
      return { error: 'invalid' as const };
    if (challenge.expiresAt <= now) {
      await tx.loginChallenge.update({ where: { id: challenge.id }, data: { invalidatedAt: now } });
      await tx.authAuditEvent.create({ data: { userId: challenge.userId, action: 'login_otp_expired', ip: ip.slice(0, 100) } });
      return { error: 'expired' as const };
    }
    const expected = codeVerifier(secret, token, code);
    if (!equalVerifier(challenge.otpHash, expected)) {
      const attempts = challenge.attempts + 1;
      await tx.loginChallenge.update({ where: { id: challenge.id }, data: { attempts, ...(attempts >= MAX_ATTEMPTS ? { invalidatedAt: now } : {}) } });
      await tx.authAuditEvent.create({ data: { userId: challenge.userId, action: 'login_otp_failed', ip: ip.slice(0, 100) } });
      return { error: attempts >= MAX_ATTEMPTS ? 'locked' as const : 'wrong' as const };
    }
    if (!assertActiveShopkeeper(challenge.user, now)) {
      await tx.loginChallenge.update({ where: { id: challenge.id }, data: { invalidatedAt: now } });
      return { error: 'account' as const };
    }
    await tx.loginChallenge.update({ where: { id: challenge.id }, data: { consumedAt: now } });
    await tx.authAuditEvent.create({ data: { userId: challenge.userId, action: 'login_otp_verified', ip: ip.slice(0, 100) } });
    return { userId: challenge.userId };
  });
  if ('error' in result) {
    if (result.error === 'expired') throw new HttpError(401, 'CHALLENGE_EXPIRED', 'Sign-in code expired. Start sign-in again.');
    if (result.error === 'locked') throw new HttpError(429, 'CHALLENGE_LOCKED', 'Too many incorrect codes. Start sign-in again.');
    if (result.error === 'wrong') throw new HttpError(401, 'INVALID_CODE', 'The sign-in code is incorrect.');
    if (result.error === 'account') throw new HttpError(403, 'SHOP_INACTIVE', 'Shop access unavailable.');
    throw new HttpError(401, 'CHALLENGE_INVALID', 'Login challenge is no longer active. Start sign-in again.');
  }
  return result.userId;
}

export async function loginRateLimits(db: PrismaClient, config: Config, identifier: string, ip: string) {
  const secret = config.RESEND_API_KEY ?? 'print-helper-auth-rate-limit-v1';
  await consumeRateLimits(db, secret, [
    { key: `login-ip:${ip}`, maximum: 30, windowMs: RATE_WINDOW_MS },
    { key: `login-account:${identifier.toLowerCase()}`, maximum: 8, windowMs: RATE_WINDOW_MS },
  ]);
}

export async function registrationRateLimits(db: PrismaClient, config: Config, username: string, ip: string) {
  const secret = config.RESEND_API_KEY ?? 'print-helper-auth-rate-limit-v1';
  await consumeRateLimits(db, secret, [
    { key: `registration-ip:${ip}`, maximum: 30, windowMs: RATE_WINDOW_MS },
    { key: `registration-account:${username.toLowerCase()}`, maximum: 8, windowMs: RATE_WINDOW_MS },
  ]);
}

export async function loginUserRateLimit(db: PrismaClient, config: Config, userId: string) {
  const secret = config.RESEND_API_KEY ?? 'print-helper-auth-rate-limit-v1';
  await consumeRateLimits(db, secret, [{ key: `login-user:${userId}`, maximum: 8, windowMs: RATE_WINDOW_MS }]);
}

export async function otpIpRateLimit(db: PrismaClient, config: Config, purpose: 'verify' | 'resend', ip: string) {
  const secret = otpSecret(config);
  await consumeRateLimits(db, secret, [{ key: `otp-${purpose}-ip:${ip}`, maximum: purpose === 'verify' ? 60 : 30, windowMs: RATE_WINDOW_MS }]);
}
