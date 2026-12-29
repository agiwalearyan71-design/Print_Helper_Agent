-- Browser print access is a short-lived shopkeeper authorization, not a spooler job.
CREATE TYPE "PrintJobStatus" AS ENUM ('authorized', 'previewed', 'awaiting_shopkeeper_confirmation', 'completed', 'cancelled', 'expired', 'failed');
CREATE TYPE "PrintAuthorizationStatus" AS ENUM ('issued', 'consumed', 'revoked', 'expired');

ALTER TABLE "PrintFile"
  ADD COLUMN "normalizedContentType" TEXT,
  ADD COLUMN "normalizedSha256" CHAR(64),
  ADD CONSTRAINT "PrintFile_normalized_evidence_check" CHECK (
    "securityStatus" <> 'passed' OR (
      "normalizedKey" IS NOT NULL AND "normalizedContentType" IN ('application/pdf', 'image/jpeg', 'image/png')
      AND "normalizedSha256" ~ '^[0-9a-f]{64}$'
    )
  );

CREATE TABLE "PrintJob" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "status" "PrintJobStatus" NOT NULL DEFAULT 'authorized',
  "requestKey" TEXT NOT NULL,
  "isReprint" BOOLEAN NOT NULL DEFAULT FALSE,
  "reprintReason" TEXT,
  "createdById" TEXT NOT NULL,
  "settingsConfirmedAt" TIMESTAMP(3),
  "settingsConfirmedById" TEXT,
  "finishedById" TEXT,
  "finishedAt" TIMESTAMP(3),
  "outcomeReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PrintJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PrintJob_reprint_reason_check" CHECK (
    ("isReprint" = FALSE AND "reprintReason" IS NULL)
    OR ("isReprint" = TRUE AND "reprintReason" IS NOT NULL AND length(btrim("reprintReason")) BETWEEN 1 AND 500)
  ),
  CONSTRAINT "PrintJob_settings_actor_check" CHECK (
    ("settingsConfirmedAt" IS NULL AND "settingsConfirmedById" IS NULL)
    OR ("settingsConfirmedAt" IS NOT NULL AND "settingsConfirmedById" IS NOT NULL)
  ),
  CONSTRAINT "PrintJob_finished_actor_check" CHECK (
    ("finishedAt" IS NULL AND "finishedById" IS NULL)
    OR ("finishedAt" IS NOT NULL AND "finishedById" IS NOT NULL)
  ),
  CONSTRAINT "PrintJob_terminal_evidence_check" CHECK (
    "status" NOT IN ('completed', 'cancelled') OR ("finishedAt" IS NOT NULL AND "finishedById" IS NOT NULL)
  ),
  CONSTRAINT "PrintJob_outcome_reason_check" CHECK ("outcomeReason" IS NULL OR length("outcomeReason") BETWEEN 1 AND 500)
);
CREATE UNIQUE INDEX "PrintJob_requestKey_key" ON "PrintJob"("requestKey");
CREATE UNIQUE INDEX "PrintJob_id_shopId_key" ON "PrintJob"("id", "shopId");
CREATE INDEX "PrintJob_shopId_status_createdAt_idx" ON "PrintJob"("shopId", "status", "createdAt");
CREATE INDEX "PrintJob_orderId_createdAt_idx" ON "PrintJob"("orderId", "createdAt");
CREATE UNIQUE INDEX "PrintJob_one_active_per_order" ON "PrintJob"("orderId")
  WHERE "status" IN ('authorized', 'previewed', 'awaiting_shopkeeper_confirmation');
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_orderId_shopId_fkey"
  FOREIGN KEY ("orderId", "shopId") REFERENCES "PrintOrder"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PrintJob_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PrintJob_createdById_shopId_fkey"
  FOREIGN KEY ("createdById", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PrintJob_settingsConfirmedById_shopId_fkey"
  FOREIGN KEY ("settingsConfirmedById", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PrintJob_finishedById_shopId_fkey"
  FOREIGN KEY ("finishedById", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PrintAuthorization" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "tokenHash" CHAR(64) NOT NULL,
  "status" "PrintAuthorizationStatus" NOT NULL DEFAULT 'issued',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PrintAuthorization_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PrintAuthorization_state_evidence_check" CHECK (
    ("status" = 'issued' AND "consumedAt" IS NULL AND "revokedAt" IS NULL)
    OR ("status" = 'consumed' AND "consumedAt" IS NOT NULL AND "revokedAt" IS NULL)
    OR ("status" = 'revoked' AND "revokedAt" IS NOT NULL)
    OR ("status" = 'expired')
  )
);
CREATE UNIQUE INDEX "PrintAuthorization_jobId_key" ON "PrintAuthorization"("jobId");
CREATE UNIQUE INDEX "PrintAuthorization_tokenHash_key" ON "PrintAuthorization"("tokenHash");
CREATE UNIQUE INDEX "PrintAuthorization_jobId_shopId_key" ON "PrintAuthorization"("jobId", "shopId");
CREATE INDEX "PrintAuthorization_shopId_status_expiresAt_idx" ON "PrintAuthorization"("shopId", "status", "expiresAt");
CREATE INDEX "PrintAuthorization_orderId_createdAt_idx" ON "PrintAuthorization"("orderId", "createdAt");
ALTER TABLE "PrintAuthorization" ADD CONSTRAINT "PrintAuthorization_jobId_shopId_fkey"
  FOREIGN KEY ("jobId", "shopId") REFERENCES "PrintJob"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PrintAuthorization_orderId_shopId_fkey"
  FOREIGN KEY ("orderId", "shopId") REFERENCES "PrintOrder"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PrintAuthorization_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
