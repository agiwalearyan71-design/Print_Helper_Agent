import { expect, it } from 'vitest';
import { generateShopQr } from './qr.js';

it('generates a scannable customer URL QR for one shop', async () => {
  const qr = await generateShopQr('CAFE-0123456789ABCDEF', 'https://print.example');
  expect(qr.shopCode).toBe('CAFE-0123456789ABCDEF');
  expect(qr.qrPayload).toBe('https://print.example/print?shop=CAFE-0123456789ABCDEF');
  expect(qr.qrDataUrl).toMatch(/^data:image\/png;base64,/);
});
