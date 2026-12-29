import { useEffect, useState } from 'react';
import {
  confirmMfaEnrollment,
  disableMfa,
  getMfaStatus,
  reauthenticateMfaSettings,
  regenerateMfaRecoveryCodes,
  startMfaEnrollment,
} from '../../services/adminApi';
import type { MfaEnrollmentStartResponse, MfaStatusResponse } from '../super-admin-mfa/mfaClient';
import { MfaEnrollmentPanel, MfaSecurityStatusPanel, RecoveryCodesPanel } from '../super-admin-mfa/SuperAdminMfaPanels';

export function SuperAdminMfaSettings() {
  const [status, setStatus] = useState<MfaStatusResponse | null>(null);
  const [enrollment, setEnrollment] = useState<MfaEnrollmentStartResponse | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function refresh() {
    try {
      setStatus(await getMfaStatus());
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to load MFA status.');
    }
  }
  useEffect(() => { void refresh(); }, []);

  async function withReauth(operation: () => Promise<void>) {
    const password = window.prompt('Enter your password to continue.');
    if (!password) return;
    setBusy(true);
    setError('');
    try {
      await reauthenticateMfaSettings(password);
      await operation();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'MFA setting could not be changed.');
    } finally {
      setBusy(false);
    }
  }

  async function begin() {
    setBusy(true);
    setError('');
    try { setEnrollment(await startMfaEnrollment()); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Enrollment could not begin.'); }
    finally { setBusy(false); }
  }

  if (recoveryCodes)
    return <RecoveryCodesPanel codes={recoveryCodes} onAcknowledged={() => { setRecoveryCodes(null); void refresh(); }} />;
  if (enrollment)
    return <MfaEnrollmentPanel enrollment={enrollment} submitting={busy} error={error} onConfirm={async (code) => {
      setBusy(true);
      setError('');
      try {
        const result = await confirmMfaEnrollment(code);
        setEnrollment(null);
        setRecoveryCodes(result.recoveryCodes);
      } catch (caught) { setError(caught instanceof Error ? caught.message : 'MFA enrollment failed.'); }
      finally { setBusy(false); }
    }} />;

  return <section className="space-y-3">
    {status && <MfaSecurityStatusPanel status={status} busy={busy} onReplaceAuthenticator={() => void withReauth(begin)} onRegenerateCodes={() => void withReauth(async () => { const result = await regenerateMfaRecoveryCodes(); setRecoveryCodes(result.recoveryCodes); })} onDisableMfa={() => void withReauth(async () => { await disableMfa(); await refresh(); })} />}
    {!status?.enrolled && <div className="panel p-5"><p className="text-sm">Authenticator enrollment has not been completed.</p><button className="button mt-3" disabled={busy} onClick={() => void begin()}>Begin MFA enrollment</button></div>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
