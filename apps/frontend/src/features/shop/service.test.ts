import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPrintDocument, submitOrderReview } from './service';

afterEach(() => vi.unstubAllGlobals());

describe('shop order review client', () => {
  it('sends the displayed version and reason to the scoped review action', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await submitOrderReview('order/id', 'accept', '2026-12-28T00:00:00.000Z', 'Reviewed documents');
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/shop/orders/order%2Fid/accept', expect.objectContaining({
      method: 'POST', credentials: 'include', cache: 'no-store',
      body: JSON.stringify({ expectedUpdatedAt: '2026-12-28T00:00:00.000Z', reason: 'Reviewed documents' }),
    }));
  });
  it('uses the authenticated one-time print credential and no-store for document preview fetches', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('synthetic preview fixture', { status: 200, headers: { 'Content-Type': 'application/pdf', 'X-Print-Job-Updated-At': '2026-12-28T00:00:00.000Z' } }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchPrintDocument('order-1', 'job-1', 'a'.repeat(64));
    expect(result.contentType).toContain('application/pdf');
    expect(result.updatedAt).toBe('2026-12-28T00:00:00.000Z');
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/shop/orders/order-1/print-jobs/job-1/document', expect.objectContaining({
      credentials: 'include', cache: 'no-store', headers: { Authorization: `Bearer ${'a'.repeat(64)}` },
    }));
  });
});
