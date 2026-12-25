import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { enqueueEmail } from '../notifications/outbox.js';
import { hashPassword, passwordSchema, usernameSchema } from './password.js';
import { createLoginLimiter } from './rate-limit.js';

const registerSchema = z
  .object({
    shopName: z.string().trim().min(2).max(100),
    username: usernameSchema,
    email: z.email().transform((value) => value.toLowerCase()),
    password: passwordSchema,
    contactPhone: z.string().trim().min(7).max(30),
    address: z.string().trim().min(5).max(300),
  })
  .strict();

export function registrationRouter(config: Config, db?: PrismaClient) {
  const router = Router();
  const limit = createLoginLimiter();
  router.post('/register', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid registration details');
    const data = parsed.data;
    limit(req.ip ?? 'unknown', data.username);
    const existingUser = await db.user.findFirst({
      where: { OR: [{ username: data.username }, { email: data.email }] },
      select: { id: true },
    });
    if (existingUser)
      throw new HttpError(409, 'CONFLICT', 'Username or email is already registered');
    const passwordHash = await hashPassword(data.password);
    try {
      const registration = await db.$transaction(async (tx) => {
        const created = await tx.registrationRequest.create({
          data: {
            shopName: data.shopName,
            username: data.username,
            email: data.email,
            passwordHash,
            contactPhone: data.contactPhone,
            address: data.address,
          },
          select: { id: true, status: true, createdAt: true },
        });
        await enqueueEmail(tx, `registration:${created.id}:admin`, config.ADMIN_NOTIFICATION_EMAIL, {
          type: 'registration_admin', shopName: data.shopName, username: data.username,
        });
        await enqueueEmail(tx, `registration:${created.id}:received`, data.email, {
          type: 'registration_received', shopName: data.shopName,
        });
        await enqueueEmail(tx, `registration:${created.id}:pending`, data.email, {
          type: 'registration_pending', shopName: data.shopName,
        });
        return created;
      });
      res.status(202).json(registration);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new HttpError(409, 'CONFLICT', 'Username or email is already registered');
      throw error;
    }
  });
  return router;
}

export async function approveRegistration(
  db: PrismaClient,
  id: string,
  actorId: string,
  ip: string,
  loginUrl: string,
) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "RegistrationRequest" WHERE id=${id} FOR UPDATE`;
    const request = await tx.registrationRequest.findUnique({ where: { id } });
    if (!request) throw new HttpError(404, 'NOT_FOUND', 'Registration not found');
    if (request.status !== 'pending')
      throw new HttpError(409, 'INVALID_STATE', 'Registration already reviewed');
    const now = new Date();
    const shop = await tx.shop.create({
      data: {
        name: request.shopName,
        code: 'CAFE-' + randomBytes(8).toString('hex').toUpperCase(),
        status: 'trial',
        trialEndsAt: new Date(now.getTime() + 10 * 86400000),
        profile: {
          create: {
            contactEmail: request.email,
            contactPhone: request.contactPhone,
            address: request.address,
          },
        },
        users: {
          create: {
            username: request.username,
            email: request.email,
            passwordHash: request.passwordHash,
            role: 'cafe_owner',
          },
        },
      },
      select: { id: true, code: true },
    });
    await tx.registrationRequest.update({
      where: { id },
      data: {
        status: 'approved',
        passwordHash: 'retired:' + randomBytes(32).toString('hex'),
        reviewedAt: now,
        reviewedById: actorId,
      },
    });
    await tx.activityLog.create({
      data: { actorId, action: 'registration_approved', details: shop.code, ip },
    });
    await enqueueEmail(tx, `registration:${id}:approved`, request.email, {
      type: 'approval', shopName: request.shopName, loginUrl,
    });
    return { shop, email: request.email, shopName: request.shopName };
  });
}

export async function rejectRegistration(
  db: PrismaClient,
  id: string,
  actorId: string,
  ip: string,
  reviewNote: string,
) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "RegistrationRequest" WHERE id=${id} FOR UPDATE`;
    const request = await tx.registrationRequest.findUnique({ where: { id } });
    if (!request) throw new HttpError(404, 'NOT_FOUND', 'Registration not found');
    if (request.status !== 'pending')
      throw new HttpError(409, 'INVALID_STATE', 'Registration already reviewed');
    await tx.registrationRequest.update({
      where: { id },
      data: {
        status: 'rejected',
        passwordHash: 'retired:' + randomBytes(32).toString('hex'),
        reviewNote,
        reviewedAt: new Date(),
        reviewedById: actorId,
      },
    });
    await tx.activityLog.create({
      data: { actorId, action: 'registration_rejected', details: id, ip },
    });
    await enqueueEmail(tx, `registration:${id}:rejected`, request.email, {
      type: 'rejection', shopName: request.shopName, note: reviewNote,
    });
    return { email: request.email, shopName: request.shopName };
  });
}
