import { useState } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Shield, ShieldCheck } from 'lucide-react';
import {
  isValidRecoveryCode,
  isValidTotpCode,
  normalizeRecoveryInput,
  normalizeTotpInput,
  safeMfaErrorMessage,
  type MfaEnrollmentStartResponse,
  type MfaStatusResponse,
} from './mfaClient';

/**
 * Super Admin MFA UI panels.
 *
 * Security invariant: enrollment secrets, TOTP codes, and recovery codes are kept strictly
 * in transient React component state — NEVER in localStorage, sessionStorage, URLs, or logs.
 */

export function MfaChallengePanel(props: {
  expiresInSeconds: number;
  submitting?: boolean;
  error?: string;
  onVerifyTotp: (code: string) => Promise<void> | void;
  onVerifyRecovery: (recoveryCode: string) => Promise<void> | void;
  onCancel?: () => void;
}) {
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [localError, setLocalError] = useState('');

  const shownError = localError || props.error || '';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalError('');
    if (mode === 'totp') {
      if (!isValidTotpCode(totpCode)) {
        setLocalError(safeMfaErrorMessage('INVALID_TOTP_FORMAT'));
        return;
      }
      await props.onVerifyTotp(totpCode);
      setTotpCode('');
    } else {
      if (!isValidRecoveryCode(recoveryCode)) {
        setLocalError(safeMfaErrorMessage('INVALID_RECOVERY_CODE_FORMAT'));
        return;
      }
      await props.onVerifyRecovery(recoveryCode);
      setRecoveryCode('');
    }
  }

  return (
    <form onSubmit={handleSubmit} className="panel p-5 space-y-4 max-w-md w-full mx-auto">
      <div className="flex items-center gap-3">
        <span className="grid size-10 rounded-panel bg-forest text-mint place-items-center shrink-0">
          <ShieldCheck className="size-5" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-lg font-bold">Super Admin verification</h2>
          <p className="text-xs text-muted">
            Expires in {Math.max(0, Math.ceil(props.expiresInSeconds / 60))} min
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2" role="tablist" aria-label="Verification method">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'totp'}
          className={`rounded-control border px-3 py-2 text-sm font-medium ${
            mode === 'totp' ? 'border-primary bg-mint/40 text-forest' : 'border-field-line text-muted'
          }`}
          onClick={() => {
            setMode('totp');
            setLocalError('');
          }}
        >
          Authenticator app
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'recovery'}
          className={`rounded-control border px-3 py-2 text-sm font-medium ${
            mode === 'recovery' ? 'border-primary bg-mint/40 text-forest' : 'border-field-line text-muted'
          }`}
          onClick={() => {
            setMode('recovery');
            setLocalError('');
          }}
        >
          Recovery code
        </button>
      </div>

      {mode === 'totp' ? (
        <label className="block text-sm">
          6-digit authenticator code
          <input
            className="field mt-1 tracking-widest text-center text-lg font-mono"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            value={totpCode}
            disabled={props.submitting}
            onChange={(e) => setTotpCode(normalizeTotpInput(e.target.value))}
          />
        </label>
      ) : (
        <label className="block text-sm">
          One-time recovery code
          <input
            className="field mt-1 tracking-wider text-center font-mono uppercase"
            type="text"
            autoComplete="off"
            placeholder="XXXX-XXXX-XXXX"
            value={recoveryCode}
            disabled={props.submitting}
            onChange={(e) => setRecoveryCode(normalizeRecoveryInput(e.target.value))}
          />
        </label>
      )}

      {shownError && (
        <div
          className="flex items-start gap-2 rounded-control border border-red-200 bg-red-50 p-3 text-sm text-red-800"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{shownError}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-2">
        <button type="submit" className="button flex-1" disabled={props.submitting}>
          {props.submitting ? 'Verifying…' : 'Verify & sign in'}
        </button>
        {props.onCancel && (
          <button
            type="button"
            className="rounded-control border border-field-line px-4 py-2 text-sm"
            disabled={props.submitting}
            onClick={props.onCancel}
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

export function MfaEnrollmentPanel(props: {
  enrollment: MfaEnrollmentStartResponse;
  submitting?: boolean;
  error?: string;
  onConfirm: (code: string) => Promise<void> | void;
}) {
  const [code, setCode] = useState('');
  const [localError, setLocalError] = useState('');

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    setLocalError('');
    if (!isValidTotpCode(code)) {
      setLocalError(safeMfaErrorMessage('INVALID_TOTP_FORMAT'));
      return;
    }
    await props.onConfirm(code);
    setCode('');
  }

  return (
    <form onSubmit={handleConfirm} className="panel p-5 space-y-4 max-w-md w-full mx-auto">
      <div className="flex items-center gap-3">
        <Shield className="size-6 text-primary shrink-0" aria-hidden="true" />
        <div>
          <h2 className="text-lg font-bold">Set up authenticator app</h2>
          <p className="text-xs text-muted">Scan the QR code, then enter the 6-digit code.</p>
        </div>
      </div>

      <div className="text-center space-y-2 rounded-control bg-canvas p-4">
        <img
          src={props.enrollment.qrDataUrl}
          alt="Authenticator enrollment QR code"
          className="mx-auto size-44 rounded-control border bg-white p-2"
        />
        <p className="text-xs text-muted">Manual setup key:</p>
        <code className="block text-xs font-mono break-all select-all">
          {props.enrollment.manualKey}
        </code>
      </div>

      <label className="block text-sm">
        Confirm 6-digit code
        <input
          className="field mt-1 tracking-widest text-center text-lg font-mono"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
          value={code}
          disabled={props.submitting}
          onChange={(e) => setCode(normalizeTotpInput(e.target.value))}
        />
      </label>

      {(localError || props.error) && (
        <p className="text-sm text-red-700" role="alert">
          {localError || props.error}
        </p>
      )}

      <button type="submit" className="button w-full" disabled={props.submitting}>
        {props.submitting ? 'Confirming…' : 'Confirm & activate MFA'}
      </button>
    </form>
  );
}

export function RecoveryCodesPanel(props: {
  codes: string[];
  onAcknowledged: () => void;
}) {
  const [saved, setSaved] = useState(false);

  return (
    <div className="panel p-5 space-y-4 max-w-md w-full mx-auto">
      <div className="flex items-center gap-3">
        <KeyRound className="size-6 text-primary shrink-0" aria-hidden="true" />
        <div>
          <h2 className="text-lg font-bold">Save your recovery codes</h2>
          <p className="text-xs text-muted">
            These codes are shown once. Each code can only be used a single time.
          </p>
        </div>
      </div>

      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-control bg-canvas p-4 font-mono text-sm">
        {props.codes.map((code) => (
          <li key={code} className="select-all text-center rounded bg-white py-1.5 border">
            {code}
          </li>
        ))}
      </ul>

      <label className="flex items-start gap-2 text-sm cursor-pointer">
        <input
          type="checkbox"
          className="mt-1"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
        />
        <span>I have stored these recovery codes in a safe place.</span>
      </label>

      <button type="button" className="button w-full" disabled={!saved} onClick={props.onAcknowledged}>
        Continue
      </button>
    </div>
  );
}

export function MfaSecurityStatusPanel(props: {
  status: MfaStatusResponse;
  busy?: boolean;
  onReplaceAuthenticator: () => void;
  onRegenerateCodes: () => void;
  onDisableMfa: () => void;
}) {
  return (
    <section className="panel p-5 space-y-4 max-w-xl w-full">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <CheckCircle2
            className={`size-5 ${props.status.enrolled ? 'text-forest' : 'text-amber-600'}`}
            aria-hidden="true"
          />
          <h2 className="text-lg font-bold">Super Admin MFA</h2>
        </div>
        <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-canvas">
          {props.status.enrolled ? 'Active' : 'Not enrolled'}
        </span>
      </div>

      {props.status.enrolled && (
        <p className="text-sm text-muted">
          Remaining one-time recovery codes: <strong>{props.status.remainingRecoveryCodes}</strong>
        </p>
      )}

      <p className="text-xs text-muted">
        Replacing your authenticator, regenerating recovery codes, or disabling MFA requires fresh
        reauthentication.
      </p>

      <div className="flex flex-col sm:flex-row gap-2">
        <button
          type="button"
          className="button flex-1"
          disabled={props.busy}
          onClick={props.onReplaceAuthenticator}
        >
          Replace authenticator
        </button>
        <button
          type="button"
          className="rounded-control border border-field-line px-4 py-2 text-sm flex-1"
          disabled={props.busy || !props.status.enrolled}
          onClick={props.onRegenerateCodes}
        >
          Regenerate recovery codes
        </button>
        <button
          type="button"
          className="rounded-control border border-red-200 text-red-700 px-4 py-2 text-sm"
          disabled={props.busy || !props.status.enrolled}
          onClick={props.onDisableMfa}
        >
          Disable MFA
        </button>
      </div>
    </section>
  );
}
