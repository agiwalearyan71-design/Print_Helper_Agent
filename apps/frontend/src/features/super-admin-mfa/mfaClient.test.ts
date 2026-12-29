import { describe, expect, it } from 'vitest';
import {
  isValidRecoveryCode,
  isValidTotpCode,
  normalizeRecoveryInput,
  normalizeTotpInput,
  safeMfaErrorMessage,
} from './mfaClient';

describe('Super Admin MFA client helpers', () => {
  it('normalizes and validates 6-digit TOTP codes', () => {
    expect(normalizeTotpInput('12a3 4567')).toBe('123456');
    expect(isValidTotpCode('123456')).toBe(true);
    expect(isValidTotpCode('12345')).toBe(false);
    expect(isValidTotpCode('abcdef')).toBe(false);
  });

  it('normalizes and validates recovery codes', () => {
    expect(normalizeRecoveryInput(' abcd-efgh-jk23 ')).toBe('ABCD-EFGH-JK23');
    expect(isValidRecoveryCode('ABCD-EFGH-JK23')).toBe(true);
    expect(isValidRecoveryCode('0000-1111-OOOO')).toBe(false);
  });

  it('maps MFA error codes to safe user-facing messages', () => {
    expect(safeMfaErrorMessage('TOTP_REPLAYED')).toMatch(/already used/);
    expect(safeMfaErrorMessage('REAUTH_REQUIRED')).toMatch(/reauthenticate/);
    expect(safeMfaErrorMessage('INTERNAL_SECRET_LEAK')).toBe(
      'Authentication verification could not be completed. Please try again.',
    );
  });
});
