import { useState } from 'react';
import { formatDate, formatMoney } from '../admin/model';
import type { OwnerData } from './service';
import { getUpiQr, recordCashPayment, setCashPaymentPolicy, submitOrderReview } from './service';
import { BrowserPrint } from './BrowserPrint';

export function OrderInbox({ orders, paymentPolicy, onRefresh }: { orders: OwnerData['orders']; paymentPolicy: OwnerData['paymentPolicy']; onRefresh: () => void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [qr, setQr] = useState<{ orderId: string; amountPaise: number; upiUri: string; qrDataUrl: string; notice: string } | null>(null);
  const act = async (order: OwnerData['orders'][number], action: 'accept' | 'reject' | 'cancel') => {
    const reason = window.prompt(action === 'accept' ? 'Reason for accepting this review?' : `${action.toUpperCase()} reason?`);
    if (reason === null) return;
    setBusy(order.id); setError('');
    try {
      await submitOrderReview(order.id, action, order.updatedAt, reason);
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Order action failed.');
    } finally { setBusy(''); }
  };
  const toggleCash = async () => {
    const reason = window.prompt(paymentPolicy.cashEnabled ? 'Reason for disabling cash collection?' : 'Confirm the shop is authorized to collect cash. Enter a reason.');
    if (reason === null) return;
    setBusy('policy'); setError('');
    try { await setCashPaymentPolicy(!paymentPolicy.cashEnabled, reason); onRefresh(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Payment policy update failed.'); }
    finally { setBusy(''); }
  };
  const cashPaid = async (order: OwnerData['orders'][number]) => {
    const reason = window.prompt('Confirm cash was collected for this order. Enter a reason.');
    if (reason === null) return;
    setBusy(order.id); setError('');
    try { await recordCashPayment(order.id, reason, `cash-${crypto.randomUUID()}`); onRefresh(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Cash payment could not be recorded.'); }
    finally { setBusy(''); }
  };
  const previewQr = async (orderId: string) => { setBusy(orderId); setError(''); try { setQr(await getUpiQr(orderId)); } catch (e) { setError(e instanceof Error ? e.message : 'UPI preview unavailable.'); } finally { setBusy(''); } };
  return <section className="space-y-3" aria-label="Shop order inbox">
    <div className="panel p-4">
      <h2 className="section-heading">Order inbox</h2>
      <p className="muted mt-1">Accept records your review only. Payment verification and browser print authorization are separate required gates. No order is printed automatically.</p>
      <p className="muted mt-1">Cash collection: {paymentPolicy.cashEnabled ? 'enabled; record only after money is collected' : 'disabled'} · UPI references and screenshots never verify payment.</p>
      <button className="button mt-2" disabled={!!busy} onClick={() => void toggleCash()}>{paymentPolicy.cashEnabled ? 'Disable cash collection' : 'Authorize cash collection'}</button>
    </div>
    {error && <p role="alert" className="text-red-700">{error} Refresh the inbox before retrying.</p>}
    {orders.length === 0 && <div className="panel p-4 muted">No orders for this shop.</div>}
    {orders.map((order) => <article className="panel p-4 space-y-3" key={order.id}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div><h3 className="font-bold">Order {order.id}</h3><p className="muted text-sm">Created {formatDate(order.createdAt)} · {order.status} · review {order.reviewStatus}</p></div>
        <div className="text-sm">{order.priceSnapshot ? `Server quote ${formatMoney(order.priceSnapshot.amountPaise)} · rule v${order.priceSnapshot.ruleVersion}` : (order.amountPaise > 0 ? `Legacy recorded amount ${formatMoney(order.amountPaise)} · no trusted quote` : 'Pricing unavailable')}</div>
      </header>
      <p className="text-sm">Payment gate: {order.paymentEligibility.eligible ? order.paymentEligibility.reason : `blocked · ${order.paymentEligibility.reason}`}{order.paidAt ? ' · legacy paidAt is not payment proof' : ''}</p>
      {order.paymentAttempts.map((attempt) => <p className="text-sm" key={attempt.id}>Payment {attempt.method}: {attempt.status} · {formatMoney(attempt.amountPaise)}{attempt.customerReference ? ' · customer reference submitted and unverified' : ''}{attempt.failureCode ? ` · ${attempt.failureCode}` : ''}</p>)}
      {order.uploadSessions.map((session) => <p className="text-sm" key={session.id}>Customer options: {JSON.stringify(session.printOptions)} · uploaded name: {session.clientFileName} · session {session.status}</p>)}
      {!order.uploadSessions.length && <p className="muted text-sm">Customer print options unavailable.</p>}
      <div className="space-y-2">
        {order.files.map((file) => <div className="rounded border p-3 text-sm" key={file.id}>
          <div className="font-medium">{file.originalName} · {file.detectedContentType ?? 'format not detected'} · {file.bytes} bytes</div>
          <div>Validated pages: {file.pageCount ?? 'not validated'} · file {file.status} · security {file.securityStatus}</div>
          <div>Scanner evidence: {file.securityCheckedAt ? `checked ${formatDate(file.securityCheckedAt)}` : 'missing'} · SHA-256 {file.sha256 ? 'present' : 'missing'} · quarantine key {file.normalizedKey ? 'present' : 'missing'}{file.failureCode ? ` · failure ${file.failureCode}` : ''}</div>
        </div>)}
        {!order.files.length && <p className="muted text-sm">No uploaded files.</p>}
      </div>
      {order.reviewReason && <p className="text-sm">Review reason: {order.reviewReason}</p>}
      {order.cancelReason && <p className="text-sm">Cancellation reason: {order.cancelReason}</p>}
      <div className="flex flex-wrap gap-2">
        {order.status === 'pending' && order.reviewStatus === 'pending' && <>
          <button className="button" disabled={!!busy} onClick={() => void act(order, 'accept')}>Accept review</button>
          <button className="button" disabled={!!busy} onClick={() => void act(order, 'reject')}>Reject</button>
        </>}
        {order.status === 'pending' && ['pending', 'accepted'].includes(order.reviewStatus) && <button className="button" disabled={!!busy} onClick={() => void act(order, 'cancel')}>Cancel order</button>}
        {paymentPolicy.cashEnabled && order.priceSnapshot && !order.paymentEligibility.eligible && <button className="button" disabled={!!busy} onClick={() => void cashPaid(order)}>Record cash collected</button>}
        {paymentPolicy.upiEnabled && order.priceSnapshot && <button className="button" disabled={!!busy} onClick={() => void previewQr(order.id)}>Preview customer payment QR</button>}
      </div>
      {qr?.orderId === order.id && <div className="rounded border p-3 text-sm flex gap-3 items-center"><img src={qr.qrDataUrl} alt={`UPI payment QR for ${formatMoney(qr.amountPaise)}`} width={128} height={128} /><div><div>Dynamic UPI request: {formatMoney(qr.amountPaise)}</div><div className="muted break-all">{qr.upiUri}</div><p className="muted mt-1">{qr.notice}</p></div></div>}
      <BrowserPrint order={order} onRefresh={onRefresh} />
    </article>)}
  </section>;
}
