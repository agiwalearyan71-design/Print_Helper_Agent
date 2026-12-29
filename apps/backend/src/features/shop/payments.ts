import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Prisma, type PrismaClient, type PaymentAttemptStatus, type PaymentMethod } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';

export type PaymentGateInput = {
  amountPaise: number | null;
  policy?: { requireVerifiedBeforeDispatch: boolean } | null;
  attempts: { status: PaymentAttemptStatus | string; amountPaise: number; currency: string }[];
  legacyPaidAt?: Date | null;
};
export function paymentEligibility(input: PaymentGateInput) {
  if (input.amountPaise === null || !Number.isSafeInteger(input.amountPaise) || input.amountPaise < 0)
    return { eligible: false, reason: 'PRICE_NOT_FINAL' as const };
  if (input.amountPaise === 0) return { eligible: true, reason: 'NO_PAYMENT_DUE' as const };
  const requiresVerification = input.policy?.requireVerifiedBeforeDispatch ?? true;
  if (!requiresVerification) return { eligible: false, reason: 'UNVERIFIED_PAYMENT_POLICY_FORBIDDEN' as const };
  const verified = input.attempts.some((attempt) => attempt.status === 'verified' && attempt.amountPaise === input.amountPaise && attempt.currency === 'INR');
  return verified ? { eligible: true, reason: 'TRUSTED_PAYMENT_VERIFIED' as const } : { eligible: false, reason: 'TRUSTED_PAYMENT_REQUIRED' as const };
}

export function verifyProviderSignature(rawBody: Uint8Array, signatureHex: string, secret: string) {
  if (!secret || !/^[a-f0-9]{64}$/i.test(signatureHex)) return false;
  const actual = Buffer.from(signatureHex, 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function createPaymentAttempt(db: PrismaClient, input: { orderId: string; shopId: string; method: PaymentMethod; idempotencyKey: string }, now = new Date()) {
  if (!/^[A-Za-z0-9._:-]{8,120}$/.test(input.idempotencyKey)) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Provide a valid payment request key.');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PrintOrder" WHERE id=${input.orderId} AND "shopId"=${input.shopId} FOR UPDATE`;
    const order = await tx.printOrder.findFirst({ where: { id: input.orderId, shopId: input.shopId }, include: { priceSnapshot: true, paymentAttempts: { where: { idempotencyKey: input.idempotencyKey } } } });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.status !== 'pending' || (order.expiresAt && order.expiresAt <= now)) throw new HttpError(409, 'ORDER_NOT_PAYABLE', 'This order is cancelled, expired, or no longer payable.');
    const price = order.priceSnapshot;
    if (!price || price.amountPaise <= 0) throw new HttpError(409, 'PRICE_NOT_PAYABLE', 'A positive final server quote is required for payment.');
    const policy = await tx.shopPaymentPolicy.findUnique({ where: { shopId: input.shopId } });
    const enabled = input.method === 'cash' ? policy?.cashEnabled : input.method === 'upi' ? policy?.upiEnabled : policy?.onlineEnabled;
    if (!enabled) throw new HttpError(409, 'PAYMENT_METHOD_DISABLED', 'This payment method is not enabled for the shop.');
    const existing = order.paymentAttempts[0];
    if (existing) {
      if (existing.method !== input.method || existing.amountPaise !== price.amountPaise || existing.currency !== price.currency)
        throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This payment request key was used for different payment details.');
      return existing;
    }
    if (input.method === 'cash') throw new HttpError(400, 'CASH_REQUIRES_SHOPKEEPER', 'Cash payments must be recorded by an authorized shopkeeper after collection.');
    return tx.paymentAttempt.create({ data: {
      orderId: order.id, shopId: order.shopId, method: input.method, amountPaise: price.amountPaise,
      currency: price.currency, idempotencyKey: input.idempotencyKey, status: 'pending',
      expiresAt: new Date(now.getTime() + 15 * 60_000),
    } });
  });
}

export async function submitUntrustedPaymentReference(db: PrismaClient, input: { attemptId: string; orderId: string; shopId: string; reference: string }) {
  const reference = input.reference.trim();
  if (!reference || reference.length > 160) throw new HttpError(400, 'INVALID_PAYMENT_REFERENCE', 'Payment reference is invalid.');
  const updated = await db.paymentAttempt.updateMany({
    where: { id: input.attemptId, orderId: input.orderId, shopId: input.shopId, method: 'upi', status: 'pending', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    data: { status: 'submitted', customerReference: reference },
  });
  if (updated.count !== 1) throw new HttpError(409, 'PAYMENT_ATTEMPT_NOT_PENDING', 'This payment attempt is not available for submission.');
  return { submitted: true, verified: false } as const;
}

export async function recordCashPaid(db: PrismaClient, input: { orderId: string; shopId: string; actorId: string; reason: string; idempotencyKey: string }, now = new Date()) {
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) throw new HttpError(400, 'INVALID_CASH_REASON', 'Record why cash collection was confirmed.');
  if (!/^[A-Za-z0-9._:-]{8,120}$/.test(input.idempotencyKey)) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Provide a valid payment request key.');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PrintOrder" WHERE id=${input.orderId} AND "shopId"=${input.shopId} FOR UPDATE`;
    const order = await tx.printOrder.findFirst({ where: { id: input.orderId, shopId: input.shopId }, include: { priceSnapshot: true } });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.status !== 'pending' || (order.expiresAt && order.expiresAt <= now)) throw new HttpError(409, 'ORDER_NOT_PAYABLE', 'This order is cancelled, expired, or no longer payable.');
    const policy = await tx.shopPaymentPolicy.findUnique({ where: { shopId: input.shopId } });
    if (!policy?.cashEnabled) throw new HttpError(409, 'CASH_DISABLED', 'Cash collection is not authorized for this shop.');
    const price = order.priceSnapshot;
    if (!price || price.amountPaise <= 0) throw new HttpError(409, 'PRICE_NOT_PAYABLE', 'A positive final server quote is required.');
    const existing = await tx.paymentAttempt.findUnique({ where: { orderId_idempotencyKey: { orderId: order.id, idempotencyKey: input.idempotencyKey } } });
    if (existing) {
      if (existing.method !== 'cash' || existing.amountPaise !== price.amountPaise) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This key belongs to another payment operation.');
      if (existing.status === 'verified') return existing;
      throw new HttpError(409, 'PAYMENT_ATTEMPT_NOT_PENDING', 'This cash payment attempt cannot be reused.');
    }
    const alreadyPaid = await tx.paymentAttempt.findFirst({ where: { orderId: order.id, status: 'verified' }, select: { id: true } });
    if (alreadyPaid) throw new HttpError(409, 'PAYMENT_ALREADY_VERIFIED', 'This order already has a verified payment.');
    const attempt = await tx.paymentAttempt.create({ data: {
      orderId: order.id, shopId: order.shopId, method: 'cash', status: 'verified',
      amountPaise: price.amountPaise, currency: price.currency, idempotencyKey: input.idempotencyKey,
      verifiedAt: now, verifiedByUserId: input.actorId,
    } });
    await tx.printOrder.update({ where: { id: order.id }, data: { paidAt: now } });
    await tx.activityLog.create({ data: { actorId: input.actorId, action: 'cash_payment_verified', details: `${order.id}: ${reason}`, ip: '' } });
    return attempt;
  });
}

export type NormalizedProviderEvent = { eventId: string; attemptId: string; paymentId: string; amountPaise: number; currency: string; status: 'paid' | 'failed' | 'pending' };
export async function applySignedProviderEvent(db: PrismaClient, input: { provider: string; rawBody: Uint8Array; signature: string; secret: string; event: NormalizedProviderEvent }, now = new Date()) {
  if (!verifyProviderSignature(input.rawBody, input.signature, input.secret)) throw new HttpError(401, 'PAYMENT_SIGNATURE_INVALID', 'Payment event signature is invalid.');
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(input.provider) || !input.event.eventId || input.event.eventId.length > 200 || !input.event.paymentId || input.event.paymentId.length > 200)
    throw new HttpError(400, 'PAYMENT_EVENT_INVALID', 'Payment event is invalid.');
  const hash = createHash('sha256').update(input.rawBody).digest('hex');
  try {
    return await db.$transaction(async (tx) => {
      const candidate = await tx.paymentAttempt.findUnique({ where: { id: input.event.attemptId }, select: { orderId: true, shopId: true, method: true } });
      if (!candidate || candidate.method !== 'online') throw new HttpError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', 'Payment attempt not found.');
      await tx.$queryRaw`SELECT id FROM "PrintOrder" WHERE id=${candidate.orderId} AND "shopId"=${candidate.shopId} FOR UPDATE`;
      const attempt = await tx.paymentAttempt.findUnique({ where: { id: input.event.attemptId }, include: { order: { include: { priceSnapshot: true } } } });
      if (!attempt) throw new HttpError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', 'Payment attempt not found.');
      await tx.paymentProviderEvent.create({ data: { provider: input.provider, providerEventId: input.event.eventId, attemptId: attempt.id, shopId: attempt.shopId, payloadSha256: hash, outcome: 'received' } });
      if (['cancelled', 'expired', 'failed'].includes(attempt.order.status)) {
        if (attempt.status !== 'verified') await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: 'failed', failureCode: 'PAYMENT_AFTER_ORDER_CLOSED' } });
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'reconciliation_required' } });
        return { replay: false, verified: attempt.status === 'verified', outcome: 'reconciliation_required' as const };
      }
      if (attempt.status !== 'verified' && attempt.expiresAt && attempt.expiresAt <= now) {
        await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: 'expired', failureCode: 'PAYMENT_ATTEMPT_EXPIRED' } });
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'expired' } });
        return { replay: false, verified: false, outcome: 'expired' as const };
      }
      if (input.event.status === 'pending') {
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'pending' } });
        return { replay: false, verified: false, outcome: 'pending' as const };
      }
      if (attempt.status === 'verified') {
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'already_verified' } });
        return { replay: false, verified: true, outcome: 'already_verified' as const };
      }
      if (['failed', 'expired', 'refunded'].includes(attempt.status)) {
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'reconciliation_required' } });
        return { replay: false, verified: false, outcome: 'reconciliation_required' as const };
      }
      const amountMatches = input.event.amountPaise === attempt.amountPaise && input.event.amountPaise === attempt.order.priceSnapshot?.amountPaise && input.event.currency === attempt.currency && input.event.currency === 'INR';
      if (!amountMatches) {
        await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: 'failed', failureCode: 'PAYMENT_AMOUNT_MISMATCH', provider: input.provider, providerPaymentId: input.event.paymentId, providerEventId: input.event.eventId } });
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'amount_mismatch' } });
        return { replay: false, verified: false, outcome: 'amount_mismatch' as const };
      }
      if (input.event.status === 'failed') {
        await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: 'failed', failureCode: 'PROVIDER_PAYMENT_FAILED', provider: input.provider, providerPaymentId: input.event.paymentId, providerEventId: input.event.eventId } });
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'failed' } });
        return { replay: false, verified: false, outcome: 'failed' as const };
      }
      const anotherVerified = await tx.paymentAttempt.findFirst({ where: { orderId: attempt.orderId, status: 'verified', id: { not: attempt.id } }, select: { id: true } });
      if (anotherVerified) {
        await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: 'failed', failureCode: 'DUPLICATE_PAYMENT_REQUIRES_RECONCILIATION', provider: input.provider, providerPaymentId: input.event.paymentId, providerEventId: input.event.eventId } });
        await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'reconciliation_required' } });
        return { replay: false, verified: false, outcome: 'reconciliation_required' as const };
      }
      await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: 'verified', verifiedAt: now, provider: input.provider, providerPaymentId: input.event.paymentId, providerEventId: input.event.eventId } });
      await tx.printOrder.update({ where: { id: attempt.orderId }, data: { paidAt: now } });
      await tx.paymentProviderEvent.update({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } }, data: { outcome: 'verified' } });
      return { replay: false, verified: true, outcome: 'verified' as const };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const event = await db.paymentProviderEvent.findUnique({ where: { provider_providerEventId: { provider: input.provider, providerEventId: input.event.eventId } } });
      if (event) {
        if (event.payloadSha256 !== hash || event.attemptId !== input.event.attemptId)
          throw new HttpError(409, 'PROVIDER_EVENT_CONFLICT', 'A provider event identifier was reused with different signed content.');
        return { replay: true, verified: event.outcome === 'verified', outcome: 'replay' as const };
      }
      const payment = await db.paymentAttempt.findFirst({ where: { provider: input.provider, providerPaymentId: input.event.paymentId }, select: { id: true } });
      if (payment) throw new HttpError(409, 'PROVIDER_PAYMENT_REPLAY', 'This provider payment ID was already applied.');
    }
    throw error;
  }
}

export async function expirePaymentAttempts(db: PrismaClient, now = new Date()) {
  const result = await db.paymentAttempt.updateMany({
    where: {
      status: { in: ['pending', 'submitted', 'verifying'] },
      OR: [
        { expiresAt: { lte: now } },
        { order: { status: { in: ['cancelled', 'expired', 'failed'] } } },
      ],
    },
    data: { status: 'expired', failureCode: 'PAYMENT_ATTEMPT_EXPIRED' },
  });
  return result.count;
}
