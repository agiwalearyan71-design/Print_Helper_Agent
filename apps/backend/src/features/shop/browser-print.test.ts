import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { consumePrintDocumentAuthorization, failPrintStream, printBlockReason, startBrowserPrint, type PrintGateFacts } from './browser-print.js';

const file = {
  id: 'file-1', originalName: 'fixture.pdf', status: 'uploaded', securityStatus: 'passed', securityCheckedAt: new Date(),
  detectedContentType: 'application/pdf', sha256: 'a'.repeat(64), pageCount: 2,
  normalizedKey: 'normalized/fixture-1', normalizedContentType: 'application/pdf', normalizedSha256: 'b'.repeat(64), failureCode: null,
};
const gate: PrintGateFacts = {
  status: 'pending', reviewStatus: 'accepted', expiresAt: null, priceAmountPaise: 500,
  paymentAttempts: [{ status: 'verified', amountPaise: 500, currency: 'INR' }],
  paymentPolicy: { requireVerifiedBeforeDispatch: true }, shopStatus: 'active', files: [file],
};
const order = {
  status: gate.status, reviewStatus: gate.reviewStatus, expiresAt: gate.expiresAt,
  shop: { status: gate.shopStatus, trialEndsAt: new Date(Date.now() + 100_000), accessEndsAt: null },
  priceSnapshot: { amountPaise: 500 }, paymentAttempts: gate.paymentAttempts, files: gate.files, printJobs: [],
};
const database = (tx: Record<string, unknown>) => ({ $transaction: (run: (value: unknown) => unknown) => run(tx) }) as unknown as PrismaClient;

describe('browser print server gates', () => {
  it('requires accepted review, verified payment, active shop and complete normalized security evidence', () => {
    expect(printBlockReason(gate)).toBeUndefined();
    expect(printBlockReason({ ...gate, reviewStatus: 'pending' })).toBe('SHOP_REVIEW_NOT_ACCEPTED');
    expect(printBlockReason({ ...gate, paymentAttempts: [] })).toBe('PAYMENT_NOT_VERIFIED');
    expect(printBlockReason({ ...gate, shopStatus: 'suspended' })).toBe('SHOP_INACTIVE');
    expect(printBlockReason({ ...gate, files: [{ ...file, securityStatus: 'pending' }] })).toBe('SECURITY_NOT_PASSED');
    expect(printBlockReason({ ...gate, files: [{ ...file, normalizedSha256: null }] })).toBe('NORMALIZED_DOCUMENT_UNAVAILABLE');
    expect(printBlockReason({ ...gate, files: [] })).toBe('PRINT_DOCUMENT_UNAVAILABLE');
  });

  it('creates a short-lived token hash and requires a reason for an explicit reprint', async () => {
    const created = vi.fn().mockResolvedValue({ id: 'job-1', updatedAt: new Date() });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      printOrder: { findFirst: vi.fn().mockResolvedValue(order) },
      shopPaymentPolicy: { findUnique: vi.fn().mockResolvedValue(gate.paymentPolicy) },
      printJob: { create: created },
      activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const result = await startBrowserPrint(database(tx), { orderId: 'order-1', shopId: 'shop-1', actorId: 'owner-1', requestKey: 'request-1234', isReprint: false });
    expect(result.authorizationToken).toMatch(/^[a-f0-9]{64}$/);
    const nested = created.mock.calls[0]![0] as { data: { authorization: { create: { tokenHash: string; expiresAt: Date } } } };
    expect(nested.data.authorization.create.tokenHash).toBe(createHash('sha256').update(result.authorizationToken).digest('hex'));
    expect(nested.data.authorization.create.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(180_000);

    const oldJobOrder = { ...order, printJobs: [{ id: 'old', status: 'completed' }] };
    const reprintTx = { ...tx, printOrder: { findFirst: vi.fn().mockResolvedValue(oldJobOrder) } };
    await expect(startBrowserPrint(database(reprintTx), { orderId: 'order-1', shopId: 'shop-1', actorId: 'owner-1', requestKey: 'request-1235', isReprint: true })).rejects.toMatchObject({ code: 'REPRINT_REASON_REQUIRED' });
    await expect(startBrowserPrint(database(reprintTx), { orderId: 'order-1', shopId: 'shop-1', actorId: 'owner-1', requestKey: 'request-1236', isReprint: false })).rejects.toMatchObject({ code: 'REPRINT_APPROVAL_REQUIRED' });
  });

  it('denies missing preview authorization and consumes a valid scoped credential once', async () => {
    const missingTx = {
      $queryRaw: vi.fn(), printAuthorization: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
    };
    await expect(consumePrintDocumentAuthorization(database(missingTx), { jobId: 'job-1', orderId: 'order-1', shopId: 'shop-1', actorId: 'owner-1', token: 'c'.repeat(64) })).rejects.toMatchObject({ code: 'PRINT_ACCESS_NOT_FOUND' });
    expect(missingTx.printAuthorization.updateMany).not.toHaveBeenCalled();

    const authorization = { id: 'auth-1', orderId: 'order-1', jobId: 'job-1', job: { orderId: 'order-1', order: { ...order, files: [file] } } };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      printAuthorization: { findFirst: vi.fn().mockResolvedValue(authorization), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      printJob: { update: vi.fn().mockResolvedValue({}) },
      shopPaymentPolicy: { findUnique: vi.fn().mockResolvedValue(gate.paymentPolicy) },
      activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const access = await consumePrintDocumentAuthorization(database(tx), { jobId: 'job-1', orderId: 'order-1', shopId: 'shop-1', actorId: 'owner-1', token: 'c'.repeat(64) });
    expect(access.key).toBe(file.normalizedKey);
    expect(access.contentType).toBe('application/pdf');
    expect(tx.printAuthorization.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: 'issued' }), data: expect.objectContaining({ status: 'consumed' }) }));
  });

  it('binds preview authorization lookup to the requested shop, order, job, actor and token', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const updateMany = vi.fn();
    const tx = { printAuthorization: { findFirst, updateMany } };
    await expect(consumePrintDocumentAuthorization(database(tx), {
      jobId: 'job-1', orderId: 'order-1', shopId: 'shop-b', actorId: 'owner-b', token: 'd'.repeat(64),
    })).rejects.toMatchObject({ code: 'PRINT_ACCESS_NOT_FOUND' });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ jobId: 'job-1', orderId: 'order-1', shopId: 'shop-b', tokenHash: createHash('sha256').update('d'.repeat(64)).digest('hex') }),
    }));
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('records stream-integrity failure and revokes consumed access without retrying', async () => {
    const tx = {
      printJob: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      printAuthorization: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    await failPrintStream(database(tx), { jobId: 'job-1', shopId: 'shop-1', actorId: 'owner-1' });
    expect(tx.printJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed', finishedById: 'owner-1' }) }));
    expect(tx.printAuthorization.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'revoked' }) }));
  });
});
