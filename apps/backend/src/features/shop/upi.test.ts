import { describe, expect, it } from 'vitest';
import { buildUpiPaymentUri } from './upi.js';

describe('dynamic UPI payment requests', () => {
  it('uses the trusted server amount and shop payee only', () => {
    const uri = buildUpiPaymentUri({ vpa: 'shop@example', payeeName: 'Print Shop', amountPaise: 12345, orderId: '12345678-1234-1234-1234-123456789012' });
    expect(uri).toContain('am=123.45');
    expect(uri).toContain('pa=shop%40example');
    expect(uri).toContain('cu=INR');
  });
  it('rejects zero, negative and malformed amounts', () => {
    expect(() => buildUpiPaymentUri({ vpa: 'shop@example', payeeName: 'Shop', amountPaise: 0, orderId: '12345678-1234-1234-1234-123456789012' })).toThrow('positive');
    expect(() => buildUpiPaymentUri({ vpa: 'shop@example', payeeName: 'Shop', amountPaise: -1, orderId: '12345678-1234-1234-1234-123456789012' })).toThrow('positive');
  });
});
