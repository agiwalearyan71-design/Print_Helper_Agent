import { createHash, createHmac } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { applySignedProviderEvent, paymentEligibility, verifyProviderSignature } from './payments.js';

describe('trusted payment gate', () => {
  it('does not treat legacy paidAt as verified payment', () => {
    expect(paymentEligibility({ amountPaise: 1000, policy: null, attempts: [], legacyPaidAt: new Date() })).toEqual({ eligible: false, reason: 'TRUSTED_PAYMENT_REQUIRED' });
  });
  it('requires a verified INR attempt for the exact quote', () => {
    expect(paymentEligibility({ amountPaise: 1000, attempts: [{ status: 'submitted', amountPaise: 1000, currency: 'INR' }] }).eligible).toBe(false);
    expect(paymentEligibility({ amountPaise: 1000, attempts: [{ status: 'verified', amountPaise: 999, currency: 'INR' }] }).eligible).toBe(false);
    expect(paymentEligibility({ amountPaise: 1000, attempts: [{ status: 'verified', amountPaise: 1000, currency: 'INR' }] })).toEqual({ eligible: true, reason: 'TRUSTED_PAYMENT_VERIFIED' });
  });
  it('treats zero total as no payment due and refuses a disabled verification gate', () => {
    expect(paymentEligibility({ amountPaise: 0, attempts: [] })).toEqual({ eligible: true, reason: 'NO_PAYMENT_DUE' });
    expect(paymentEligibility({ amountPaise: 100, policy: { requireVerifiedBeforeDispatch: false }, attempts: [] }).eligible).toBe(false);
  });
  it('checks generic HMAC signatures over exact callback bytes', () => {
    const raw = Buffer.from('{"event":"paid"}'), secret = 'provider-test-double-secret';
    const signature = createHmac('sha256', secret).update(raw).digest('hex');
    expect(verifyProviderSignature(raw, signature, secret)).toBe(true);
    expect(verifyProviderSignature(raw, signature.toUpperCase(), secret)).toBe(true);
    expect(verifyProviderSignature(Buffer.from('{"event":"failed"}'), signature, secret)).toBe(false);
    expect(verifyProviderSignature(raw, 'bad', secret)).toBe(false);
    expect(verifyProviderSignature(raw, signature, '')).toBe(false);
  });

  it('replays only the same stored provider event payload and rejects an event-id collision', async () => {
    const rawBody = Buffer.from('{"id":"evt-1","attempt":"attempt-1","status":"paid"}');
    const secret = 'provider-test-double-secret';
    const signature = createHmac('sha256', secret).update(rawBody).digest('hex');
    const event = { eventId: 'evt-1', attemptId: 'attempt-1', paymentId: 'pay-1', amountPaise: 100, currency: 'INR', status: 'paid' as const };
    const duplicate = new Prisma.PrismaClientKnownRequestError('unique collision', { code: 'P2002', clientVersion: '6.19.3' });
    const db = {
      $transaction: vi.fn().mockRejectedValue(duplicate),
      paymentProviderEvent: { findUnique: vi.fn().mockResolvedValue({ payloadSha256: createHmac('sha256', 'unused').update('different').digest('hex'), attemptId: 'attempt-1', outcome: 'verified' }) },
      paymentAttempt: { findFirst: vi.fn() },
    } as unknown as PrismaClient;
    await expect(applySignedProviderEvent(db, { provider: 'test', rawBody, signature, secret, event })).rejects.toMatchObject({ code: 'PROVIDER_EVENT_CONFLICT' });
    expect(db.paymentAttempt.findFirst).not.toHaveBeenCalled();

    const payloadSha256 = createHash('sha256').update(rawBody).digest('hex');
    const replayDb = {
      $transaction: vi.fn().mockRejectedValue(duplicate),
      paymentProviderEvent: { findUnique: vi.fn().mockResolvedValue({ payloadSha256, attemptId: 'attempt-1', outcome: 'verified' }) },
      paymentAttempt: { findFirst: vi.fn() },
    } as unknown as PrismaClient;
    await expect(applySignedProviderEvent(replayDb, { provider: 'test', rawBody, signature, secret, event })).resolves.toMatchObject({ replay: true, verified: true });
  });
});
