ALTER TABLE "Session"
ADD COLUMN "mfaReauthenticatedAt" TIMESTAMP(3);

CREATE TYPE "SuperAdminMfaAuditAction" AS ENUM (
  'mfa_enrollment_started',
  'mfa_enrolled',
  'mfa_verified',
  'mfa_failed',
  'mfa_replay_blocked',
  'mfa_recovery_code_used',
  'mfa_recovery_codes_regenerated',
  'mfa_authenticator_replaced',
  'mfa_disabled',
  'mfa_disable_denied',
  'mfa_challenge_created',
  'mfa_challenge_expired',
  'mfa_reauthenticated'
);

CREATE TABLE "SuperAdminMfaEnrollment" (
  "userId" TEXT NOT NULL,
  "enrolled" BOOLEAN NOT NULL DEFAULT false,
  "encryptedSecret" TEXT,
  "pendingEncryptedSecret" TEXT,
  "pendingExpiresAt" TIMESTAMP(3),
  "lastAcceptedTimeStep" INTEGER,
  "enrolledAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SuperAdminMfaEnrollment_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "SuperAdminMfaEnrollment_step_check"
    CHECK ("lastAcceptedTimeStep" IS NULL OR "lastAcceptedTimeStep" >= 0),
  CONSTRAINT "SuperAdminMfaEnrollment_active_secret_check"
    CHECK (NOT "enrolled" OR ("encryptedSecret" IS NOT NULL AND "enrolledAt" IS NOT NULL))
);

CREATE TABLE "SuperAdminRecoveryCode" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "codeHash" CHAR(64) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SuperAdminRecoveryCode_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SuperAdminRecoveryCode_state_check"
    CHECK ("consumedAt" IS NULL OR "revokedAt" IS NULL)
);

CREATE TABLE "SuperAdminMfaChallenge" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "challengeHash" CHAR(64) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "invalidatedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SuperAdminMfaChallenge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SuperAdminMfaChallenge_attempts_check" CHECK ("attempts" BETWEEN 0 AND 5),
  CONSTRAINT "SuperAdminMfaChallenge_state_check"
    CHECK ("consumedAt" IS NULL OR "invalidatedAt" IS NULL)
);

CREATE TABLE "SuperAdminMfaAuditEvent" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "action" "SuperAdminMfaAuditAction" NOT NULL,
  "ip" TEXT NOT NULL DEFAULT '',
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SuperAdminMfaAuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SuperAdminRecoveryCode_userId_codeHash_key"
ON "SuperAdminRecoveryCode"("userId", "codeHash");
CREATE INDEX "SuperAdminRecoveryCode_userId_consumedAt_revokedAt_idx"
ON "SuperAdminRecoveryCode"("userId", "consumedAt", "revokedAt");
CREATE UNIQUE INDEX "SuperAdminMfaChallenge_challengeHash_key"
ON "SuperAdminMfaChallenge"("challengeHash");
CREATE INDEX "SuperAdminMfaChallenge_userId_expiresAt_idx"
ON "SuperAdminMfaChallenge"("userId", "expiresAt");
CREATE INDEX "SuperAdminMfaAuditEvent_userId_createdAt_idx"
ON "SuperAdminMfaAuditEvent"("userId", "createdAt");
CREATE INDEX "SuperAdminMfaAuditEvent_action_createdAt_idx"
ON "SuperAdminMfaAuditEvent"("action", "createdAt");

ALTER TABLE "SuperAdminMfaEnrollment"
ADD CONSTRAINT "SuperAdminMfaEnrollment_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SuperAdminRecoveryCode"
ADD CONSTRAINT "SuperAdminRecoveryCode_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SuperAdminMfaChallenge"
ADD CONSTRAINT "SuperAdminMfaChallenge_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SuperAdminMfaAuditEvent"
ADD CONSTRAINT "SuperAdminMfaAuditEvent_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
