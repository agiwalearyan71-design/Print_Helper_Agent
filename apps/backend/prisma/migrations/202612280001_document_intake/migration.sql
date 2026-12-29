-- Additive Stage 1 document intake metadata.
-- Existing FileStatus, storage lifecycle columns, and order payment columns are unchanged.
CREATE TYPE "UploadSessionStatus" AS ENUM ('issued', 'receiving', 'completed', 'failed', 'expired', 'cancelled');
CREATE TYPE "FileSecurityStatus" AS ENUM ('pending', 'scanning', 'passed', 'failed', 'error');

ALTER TABLE "PrintOrder"
  ADD CONSTRAINT "PrintOrder_id_shopId_key" UNIQUE ("id", "shopId");

CREATE TABLE "UploadSession" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "tokenHash" CHAR(64) NOT NULL,
  "status" "UploadSessionStatus" NOT NULL DEFAULT 'issued',
  "objectKey" TEXT NOT NULL,
  "expectedBytes" BIGINT NOT NULL,
  "receivedBytes" BIGINT,
  "clientFileName" TEXT NOT NULL,
  "declaredContentType" TEXT,
  "printOptions" JSONB NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UploadSession_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UploadSession_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "UploadSession_expectedBytes_check" CHECK ("expectedBytes" > 0 AND "expectedBytes" <= 26214400),
  CONSTRAINT "UploadSession_receivedBytes_check" CHECK ("receivedBytes" IS NULL OR ("receivedBytes" > 0 AND "receivedBytes" <= "expectedBytes")),
  CONSTRAINT "UploadSession_filename_check" CHECK (length("clientFileName") BETWEEN 1 AND 255),
  CONSTRAINT "UploadSession_declaredContentType_check" CHECK ("declaredContentType" IS NULL OR length("declaredContentType") BETWEEN 1 AND 255),
  CONSTRAINT "UploadSession_status_timestamps_check" CHECK (
    ("status" <> 'receiving' OR ("consumedAt" IS NOT NULL AND "startedAt" IS NOT NULL))
    AND ("status" <> 'completed' OR ("consumedAt" IS NOT NULL AND "completedAt" IS NOT NULL AND "receivedBytes" IS NOT NULL))
  )
);

CREATE UNIQUE INDEX "UploadSession_tokenHash_key" ON "UploadSession"("tokenHash");
CREATE UNIQUE INDEX "UploadSession_objectKey_key" ON "UploadSession"("objectKey");
CREATE UNIQUE INDEX "UploadSession_id_orderId_key" ON "UploadSession"("id", "orderId");
CREATE UNIQUE INDEX "UploadSession_id_shopId_key" ON "UploadSession"("id", "shopId");
CREATE INDEX "UploadSession_shopId_status_expiresAt_idx" ON "UploadSession"("shopId", "status", "expiresAt");
CREATE INDEX "UploadSession_orderId_createdAt_idx" ON "UploadSession"("orderId", "createdAt");

ALTER TABLE "PrintFile"
  ADD COLUMN "uploadSessionId" TEXT,
  ADD COLUMN "originalName" TEXT,
  ADD COLUMN "declaredContentType" TEXT,
  ADD COLUMN "detectedContentType" TEXT,
  ADD COLUMN "sha256" CHAR(64),
  ADD COLUMN "securityStatus" "FileSecurityStatus" NOT NULL DEFAULT 'pending',
  ADD COLUMN "normalizedKey" TEXT,
  ADD COLUMN "previewKey" TEXT,
  ADD COLUMN "pageCount" INTEGER,
  ADD COLUMN "securityCheckedAt" TIMESTAMP(3),
  ADD COLUMN "failureCode" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD CONSTRAINT "PrintFile_security_evidence_check" CHECK (
    "securityStatus" <> 'passed'
    OR ("securityCheckedAt" IS NOT NULL AND "detectedContentType" IS NOT NULL AND "sha256" IS NOT NULL AND "normalizedKey" IS NOT NULL)
  ),
  ADD CONSTRAINT "PrintFile_sha256_check" CHECK ("sha256" IS NULL OR "sha256" ~ '^[0-9a-fA-F]{64}$'),
  ADD CONSTRAINT "PrintFile_pageCount_check" CHECK ("pageCount" IS NULL OR "pageCount" > 0),
  ADD CONSTRAINT "PrintFile_metadata_lengths_check" CHECK (
    ("originalName" IS NULL OR length("originalName") BETWEEN 1 AND 255)
    AND ("declaredContentType" IS NULL OR length("declaredContentType") BETWEEN 1 AND 255)
    AND ("detectedContentType" IS NULL OR length("detectedContentType") BETWEEN 1 AND 255)
    AND ("failureCode" IS NULL OR length("failureCode") BETWEEN 1 AND 100)
  );

CREATE UNIQUE INDEX "PrintFile_uploadSessionId_key" ON "PrintFile"("uploadSessionId");
CREATE UNIQUE INDEX "PrintFile_uploadSessionId_orderId_key" ON "PrintFile"("uploadSessionId", "orderId");
CREATE UNIQUE INDEX "PrintFile_normalizedKey_key" ON "PrintFile"("normalizedKey");
CREATE UNIQUE INDEX "PrintFile_previewKey_key" ON "PrintFile"("previewKey");
CREATE INDEX "PrintFile_orderId_securityStatus_status_createdAt_idx" ON "PrintFile"("orderId", "securityStatus", "status", "createdAt");

ALTER TABLE "UploadSession"
  ADD CONSTRAINT "UploadSession_orderId_shopId_fkey"
  FOREIGN KEY ("orderId", "shopId") REFERENCES "PrintOrder"("id", "shopId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PrintFile"
  ADD CONSTRAINT "PrintFile_uploadSessionId_orderId_fkey"
  FOREIGN KEY ("uploadSessionId", "orderId") REFERENCES "UploadSession"("id", "orderId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
