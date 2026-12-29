import { useEffect, useRef, useState } from 'react';
import { formatMoney } from '../admin/model';
import type { OwnerData } from './service';
import { cancelBrowserPrintSession, confirmBrowserPrintSettings, fetchPrintDocument, finishBrowserPrint, startBrowserPrint } from './service';

type ActiveSession = { jobId: string; token: string; expiresAt: string; updatedAt: string; objectUrl: string; phase: 'preview' | 'confirmed' | 'dialog' };
const activeStatuses = new Set(['authorized', 'previewed', 'awaiting_shopkeeper_confirmation']);

export function BrowserPrint({ order, onRefresh }: { order: OwnerData['orders'][number]; onRefresh: () => void }) {
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const activeJob = order.printJobs.find((job) => activeStatuses.has(job.status));
  const file = order.files[0];
  const fileReady = order.files.length === 1 && file?.status === 'uploaded' && file.securityStatus === 'passed' && !!file.securityCheckedAt && !!file.sha256 && !!file.normalizedKey && !!file.normalizedSha256 && !!file.normalizedContentType && !file.failureCode && !!file.pageCount && file.pageCount > 0;
  const eligible = order.status === 'pending' && order.reviewStatus === 'accepted' && !!order.priceSnapshot && order.paymentEligibility.eligible && fileReady;
  useEffect(() => {
    if (!session) return;
    const ms = Math.max(0, new Date(session.expiresAt).getTime() - Date.now());
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(session.objectUrl);
      setSession(null);
      setError('Print access expired. No retry was started; create an explicit new attempt if needed.');
      onRefresh();
    }, ms);
    return () => window.clearTimeout(timer);
  }, [session, onRefresh]);
  useEffect(() => () => { if (session?.objectUrl) URL.revokeObjectURL(session.objectUrl); }, [session?.objectUrl]);

  const begin = async () => {
    const isReprint = order.printJobs.length > 0;
    const reprintReason = isReprint ? window.prompt('This is a new print attempt. Enter an explicit reprint reason.') : undefined;
    if (isReprint && reprintReason === null) return;
    setBusy(true); setError('');
    try {
      const created = await startBrowserPrint(order.id, isReprint, reprintReason ?? undefined);
      const document = await fetchPrintDocument(order.id, created.jobId, created.authorizationToken);
      const objectUrl = URL.createObjectURL(document.blob);
      if (!document.updatedAt) { URL.revokeObjectURL(objectUrl); throw new Error('Print session version was not returned.'); }
      setSession({ jobId: created.jobId, token: created.authorizationToken, expiresAt: created.expiresAt, updatedAt: document.updatedAt, objectUrl, phase: 'preview' });
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Print preview unavailable.');
      onRefresh();
    } finally { setBusy(false); }
  };
  const confirmSettings = async () => {
    if (!session) return;
    setBusy(true); setError('');
    try {
      const result = await confirmBrowserPrintSettings(session.jobId, session.token, session.updatedAt);
      setSession({ ...session, updatedAt: result.updatedAt, phase: 'confirmed' });
      onRefresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Settings confirmation failed.'); }
    finally { setBusy(false); }
  };
  const openDialog = () => {
    if (!session || Date.now() >= new Date(session.expiresAt).getTime()) {
      setError('Print access expired.'); return;
    }
    const target = frame.current?.contentWindow;
    if (!target) { setError('The browser preview is not ready.'); return; }
    setSession({ ...session, phase: 'dialog' });
    target.focus();
    target.print();
  };
  const finish = async (outcome: 'success' | 'failure' | 'cancelled') => {
    if (!session) return;
    const reason = outcome === 'success' ? undefined : window.prompt(outcome === 'failure' ? 'Why did the print attempt fail?' : 'Why was the print attempt cancelled?');
    if (outcome !== 'success' && reason === null) return;
    setBusy(true); setError('');
    try {
      const response = await finishBrowserPrint(session.jobId, session.token, session.updatedAt, outcome, reason ?? undefined);
      if (response.physicalOutputVerified !== false) throw new Error('Unexpected print result.');
      URL.revokeObjectURL(session.objectUrl); setSession(null); onRefresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Print outcome could not be recorded. No automatic retry was started.'); }
    finally { setBusy(false); }
  };
  const cancelSession = async () => {
    if (!session) return;
    const reason = window.prompt('Why are you cancelling this print session?');
    if (reason === null) return;
    setBusy(true); setError('');
    try {
      await cancelBrowserPrintSession(session.jobId, session.token, session.updatedAt, reason);
      URL.revokeObjectURL(session.objectUrl); setSession(null); onRefresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Print session cancellation failed.'); }
    finally { setBusy(false); }
  };
  const options = order.priceSnapshot?.options as { paperSize?: string; colourMode?: string; duplex?: boolean; copies?: number } | undefined;
  const calculation = order.priceSnapshot?.calculation as { validatedPageCount?: number; sheetCount?: number } | undefined;
  return <section className="rounded border p-3 space-y-2" aria-label="Browser print">
    <h4 className="font-bold">Browser print</h4>
    <p className="text-sm">{eligible ? 'All server print gates currently pass.' : `Print blocked: ${!order.priceSnapshot ? 'trusted quote missing' : !order.paymentEligibility.eligible ? 'payment gate is not satisfied' : !fileReady ? 'normalized, security-passed file unavailable' : order.reviewStatus !== 'accepted' ? 'shopkeeper acceptance required' : 'order is not pending'}.`}</p>
    {order.priceSnapshot && <p className="text-sm">{calculation?.validatedPageCount ?? file?.pageCount ?? '—'} pages · {options?.paperSize ?? '—'} · {options?.colourMode === 'colour' ? 'Colour' : options?.colourMode === 'bw' ? 'Black & white' : '—'} · {options?.duplex ? 'Duplex' : 'Single-sided'} · {options?.copies ?? '—'} copies · {formatMoney(order.priceSnapshot.amountPaise)}{typeof calculation?.sheetCount === 'number' ? ` · ${calculation.sheetCount} sheets` : ''}</p>}
    <p className="muted text-xs">The browser print dialog cannot guarantee printer selection or exact physical copy count. A shopkeeper report is not proof of physical output.</p>
    {activeJob && !session && <p className="text-sm">Print attempt {activeJob.status}. This attempt is not automatically retried. Review its status before starting an explicit reprint.</p>}
    {!session && <button className="button" disabled={!eligible || !!activeJob || busy} onClick={() => void begin()}>{order.printJobs.length ? 'Approve explicit reprint' : 'Start browser print'}</button>}
    {session && <div className="space-y-2">
      <p className="text-sm">Preview is available until {new Date(session.expiresAt).toLocaleTimeString()}. Confirm the displayed options before opening the normal browser print dialog.</p>
      <iframe ref={frame} className="h-[60vh] w-full border" src={session.objectUrl} title="Validated print preview" />
      {session.phase === 'preview' && <div className="flex flex-wrap gap-2"><button className="button" disabled={busy} onClick={() => void confirmSettings()}>Confirm displayed settings</button><button className="button" disabled={busy} onClick={() => void cancelSession()}>Cancel print session</button></div>}
      {session.phase === 'confirmed' && <button className="button" disabled={busy} onClick={openDialog}>Open browser print dialog</button>}
      {session.phase === 'dialog' && <div className="space-y-2"><p className="muted text-sm">After reviewing the dialog, report what happened. Closing the dialog does not record a result.</p><div className="flex flex-wrap gap-2"><button className="button" disabled={busy} onClick={() => void finish('success')}>I report the attempt complete</button><button className="button" disabled={busy} onClick={() => void finish('failure')}>Report failure</button><button className="button" disabled={busy} onClick={() => void finish('cancelled')}>Report cancellation</button></div></div>}
    </div>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </section>;
}
