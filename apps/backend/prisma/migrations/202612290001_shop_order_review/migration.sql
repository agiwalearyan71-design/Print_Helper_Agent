-- Separate shop review from per-file security, payment verification, and print execution.
CREATE TYPE "ReviewStatus" AS ENUM ('pending', 'accepted', 'rejected');

CREATE UNIQUE INDEX "User_id_shopId_key" ON "User"("id", "shopId");

ALTER TABLE "PrintOrder"
  ADD COLUMN "reviewStatus" "ReviewStatus" NOT NULL DEFAULT 'pending',
  ADD COLUMN "reviewedAt" TIMESTAMP(3),
  ADD COLUMN "reviewedById" TEXT,
  ADD COLUMN "reviewReason" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "expiredAt" TIMESTAMP(3),
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "cancelledById" TEXT,
  ADD COLUMN "cancelReason" TEXT,
  ADD CONSTRAINT "PrintOrder_review_evidence_check" CHECK (
    ("reviewStatus" = 'pending' AND "reviewedAt" IS NULL AND "reviewedById" IS NULL AND "reviewReason" IS NULL)
    OR
    ("reviewStatus" IN ('accepted', 'rejected') AND "reviewedAt" IS NOT NULL AND "reviewedById" IS NOT NULL
      AND "reviewReason" IS NOT NULL AND length(btrim("reviewReason")) BETWEEN 1 AND 500)
  ),
  ADD CONSTRAINT "PrintOrder_expiry_evidence_check" CHECK (
    "expiredAt" IS NULL OR ("status" = 'expired' AND "expiresAt" IS NOT NULL AND "expiredAt" >= "expiresAt")
  ),
  ADD CONSTRAINT "PrintOrder_cancellation_evidence_check" CHECK (
    ("cancelledAt" IS NULL AND "cancelledById" IS NULL AND "cancelReason" IS NULL)
    OR
    ("status" = 'cancelled' AND "cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) BETWEEN 1 AND 500)
  );

CREATE INDEX "PrintOrder_shopId_reviewStatus_createdAt_idx" ON "PrintOrder"("shopId", "reviewStatus", "createdAt");
CREATE INDEX "PrintOrder_status_expiresAt_idx" ON "PrintOrder"("status", "expiresAt");

ALTER TABLE "PrintOrder"
  ADD CONSTRAINT "PrintOrder_reviewedById_shopId_fkey"
    FOREIGN KEY ("reviewedById", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PrintOrder_cancelledById_shopId_fkey"
    FOREIGN KEY ("cancelledById", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE;
