import { HttpError } from '../../middleware/errors.js';

export function buildUpiPaymentUri(input: { vpa: string; payeeName: string; amountPaise: number; orderId: string }) {
  const vpa = input.vpa.trim();
  const payeeName = input.payeeName.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,126}@[A-Za-z][A-Za-z0-9.-]{1,126}$/.test(vpa)) throw new HttpError(422, 'UPI_VPA_INVALID', 'The shop UPI address is invalid.');
  if (!payeeName || payeeName.length > 100) throw new HttpError(422, 'UPI_PAYEE_INVALID', 'The shop UPI payee name is invalid.');
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0 || input.amountPaise > 2_147_483_647) throw new HttpError(422, 'UPI_AMOUNT_INVALID', 'A positive trusted order total is required.');
  if (!/^[a-f0-9-]{16,80}$/i.test(input.orderId)) throw new HttpError(400, 'ORDER_ID_INVALID', 'The order identifier is invalid.');
  const query = new URLSearchParams({ pa: vpa, pn: payeeName, am: (input.amountPaise / 100).toFixed(2), cu: 'INR', tn: `Print order ${input.orderId}` });
  return `upi://pay?${query.toString()}`;
}
