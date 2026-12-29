export const TOTP_CODE_RE = /^\d{6}$/;
export const RECOVERY_CODE_RE = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;

export function normalizeTotpInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function isValidTotpCode(code: string): boolean {
  return TOTP_CODE_RE.test(code.trim());
}

export function normalizeRecoveryInput(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z2-9-]/g, '').slice(0, 14);
}

export function isValidRecoveryCode(code: string): boolean {
  return RECOVERY_CODE_RE.test(code.trim().toUpperCase());
}

export function safeMfaErrorMessage(code: string): string {
  switch (code) {
    case 'INVALID_TOTP_FORMAT':
      return 'Enter the 6-digit code from your authenticator app.';
    case 'INVALID_TOTP_CODE':
      return 'That code is incorrect. Check your device clock and try again.';
    case 'TOTP_REPLAYED':
      return 'That code was already used. Wait for the next 30-second code.';
    case 'INVALID_RECOVERY_CODE_FORMAT':
    case 'INVALID_RECOVERY_CODE':
      return 'That recovery code is invalid or has already been used.';
    case 'CHALLENGE_EXPIRED':
    case 'CHALLENGE_INVALID':
      return 'Your sign-in challenge expired. Please sign in with your password again.';
    case 'CHALLENGE_LOCKED':
    case 'MFA_RATE_LIMITED':
      return 'Too many failed attempts. Please wait and try again later.';
    case 'REAUTH_REQUIRED':
      return 'Please reauthenticate with your password before changing MFA settings.';
    case 'MFA_BOOTSTRAP_REQUIRED':
      return 'Initial Super Admin MFA enrollment requires trusted bootstrap authorization.';
    case 'MFA_NOT_ENROLLED':
      return 'Super Admin MFA enrollment must be completed before accessing admin controls.';
    default:
      return 'Authentication verification could not be completed. Please try again.';
  }
}

export type MfaChallengeResponse = {
  challengeToken: string;
  expiresInSeconds: number;
};

export type MfaEnrollmentStartResponse = {
  qrDataUrl: string;
  manualKey: string;
  expiresAt: string;
};

export type MfaStatusResponse = {
  enrolled: boolean;
  enrolledAt: string | null;
  remainingRecoveryCodes: number;
};
