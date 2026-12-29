-- Provider-independent pricing and payment evidence. No external provider is enabled here.
CREATE TYPE "PaperSize" AS ENUM ('A4', 'A3');
CREATE TYPE "ColourMode" AS ENUM ('bw', 'colour');
CREATE TYPE "PaymentMethod" AS ENUM ('cash', 'upi', 'online');
CREATE TYPE "PaymentAttemptStatus" AS ENUM ('pending', 'submitted', 'verifying', 'verified', 'failed', 'expired', 'refunded');

CREATE TABLE "ShopPricingRule" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "paperSize" "PaperSize" NOT NULL,
  "colourMode" "ColourMode" NOT NULL,
  "duplex" BOOLEAN NOT NULL,
  "version" INTEGER NOT NULL,
  "pricePerSheetPaise" INTEGER NOT NULL,
  "effectiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "retiredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopPricingRule_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ShopPricingRule_price_check" CHECK ("pricePerSheetPaise" >= 0),
  CONSTRAINT "ShopPricingRule_version_check" CHECK ("version" > 0),
  CONSTRAINT "ShopPricingRule_retirement_check" CHECK ("retiredAt" IS NULL OR "retiredAt" >= "effectiveAt")
);
CREATE UNIQUE INDEX "ShopPricingRule_shopId_paperSize_colourMode_duplex_version_key"
  ON "ShopPricingRule"("shopId", "paperSize", "colourMode", "duplex", "version");
CREATE UNIQUE INDEX "ShopPricingRule_id_shopId_key" ON "ShopPricingRule"("id", "shopId");
CREATE INDEX "ShopPricingRule_shopId_effectiveAt_idx" ON "ShopPricingRule"("shopId", "effectiveAt");
ALTER TABLE "ShopPricingRule" ADD CONSTRAINT "ShopPricingRule_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "OrderPriceSnapshot" (
  "orderId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "ruleId" TEXT NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "ruleVersion" INTEGER NOT NULL,
  "amountPaise" INTEGER NOT NULL,
  "options" JSONB NOT NULL,
  "calculation" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderPriceSnapshot_pkey" PRIMARY KEY ("orderId"),
  CONSTRAINT "OrderPriceSnapshot_amount_check" CHECK ("amountPaise" >= 0),
  CONSTRAINT "OrderPriceSnapshot_currency_check" CHECK ("currency" = 'INR')
);
CREATE INDEX "OrderPriceSnapshot_shopId_createdAt_idx" ON "OrderPriceSnapshot"("shopId", "createdAt");
CREATE UNIQUE INDEX "OrderPriceSnapshot_orderId_shopId_key" ON "OrderPriceSnapshot"("orderId", "shopId");
ALTER TABLE "OrderPriceSnapshot" ADD CONSTRAINT "OrderPriceSnapshot_orderId_shopId_fkey"
  FOREIGN KEY ("orderId", "shopId") REFERENCES "PrintOrder"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "OrderPriceSnapshot_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "OrderPriceSnapshot_ruleId_shopId_fkey"
  FOREIGN KEY ("ruleId", "shopId") REFERENCES "ShopPricingRule"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "reject_order_price_snapshot_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Order price snapshots are immutable';
END;
$$;
CREATE TRIGGER "OrderPriceSnapshot_immutable"
  BEFORE UPDATE OR DELETE ON "OrderPriceSnapshot"
  FOR EACH ROW EXECUTE FUNCTION "reject_order_price_snapshot_mutation"();

CREATE TABLE "ShopPaymentPolicy" (
  "shopId" TEXT NOT NULL,
  "requireVerifiedBeforeDispatch" BOOLEAN NOT NULL DEFAULT TRUE,
  "cashEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "upiEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "onlineEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "updatedById" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopPaymentPolicy_pkey" PRIMARY KEY ("shopId"),
  CONSTRAINT "ShopPaymentPolicy_verified_gate_check" CHECK ("requireVerifiedBeforeDispatch" = TRUE)
);
ALTER TABLE "ShopPaymentPolicy" ADD CONSTRAINT "ShopPaymentPolicy_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ShopPaymentPolicy_updatedById_shopId_fkey"
  FOREIGN KEY ("updatedById", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PaymentAttempt" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'pending',
  "amountPaise" INTEGER NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "idempotencyKey" TEXT NOT NULL,
  "provider" TEXT,
  "providerPaymentId" TEXT,
  "providerEventId" TEXT,
  "customerReference" TEXT,
  "verifiedAt" TIMESTAMP(3),
  "verifiedByUserId" TEXT,
  "expiresAt" TIMESTAMP(3),
  "failureCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentAttempt_amount_check" CHECK ("amountPaise" > 0 AND "currency" = 'INR'),
  CONSTRAINT "PaymentAttempt_verification_evidence_check" CHECK (
    ("status" = 'verified' AND "verifiedAt" IS NOT NULL)
    OR ("status" <> 'verified' AND "verifiedAt" IS NULL AND "verifiedByUserId" IS NULL)
  ),
  CONSTRAINT "PaymentAttempt_cash_evidence_check" CHECK (
    ("method" = 'cash' AND "status" = 'verified' AND "verifiedByUserId" IS NOT NULL)
    OR ("verifiedByUserId" IS NULL)
  )
);
CREATE UNIQUE INDEX "PaymentAttempt_orderId_idempotencyKey_key" ON "PaymentAttempt"("orderId", "idempotencyKey");
CREATE UNIQUE INDEX "PaymentAttempt_provider_providerPaymentId_key" ON "PaymentAttempt"("provider", "providerPaymentId");
CREATE UNIQUE INDEX "PaymentAttempt_provider_providerEventId_key" ON "PaymentAttempt"("provider", "providerEventId");
CREATE INDEX "PaymentAttempt_shopId_status_createdAt_idx" ON "PaymentAttempt"("shopId", "status", "createdAt");
CREATE INDEX "PaymentAttempt_orderId_status_idx" ON "PaymentAttempt"("orderId", "status");
CREATE UNIQUE INDEX "PaymentAttempt_id_shopId_key" ON "PaymentAttempt"("id", "shopId");
CREATE UNIQUE INDEX "PaymentAttempt_one_verified_per_order" ON "PaymentAttempt"("orderId") WHERE "status" = 'verified';
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_orderId_shopId_fkey"
  FOREIGN KEY ("orderId", "shopId") REFERENCES "PrintOrder"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PaymentAttempt_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PaymentAttempt_verifiedByUserId_shopId_fkey"
  FOREIGN KEY ("verifiedByUserId", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PaymentProviderEvent" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "providerEventId" TEXT NOT NULL,
  "attemptId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "payloadSha256" CHAR(64) NOT NULL,
  "outcome" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentProviderEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentProviderEvent_outcome_check" CHECK (length("outcome") BETWEEN 1 AND 80),
  CONSTRAINT "PaymentProviderEvent_hash_check" CHECK ("payloadSha256" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "PaymentProviderEvent_provider_providerEventId_key" ON "PaymentProviderEvent"("provider", "providerEventId");
CREATE INDEX "PaymentProviderEvent_attemptId_receivedAt_idx" ON "PaymentProviderEvent"("attemptId", "receivedAt");
ALTER TABLE "PaymentProviderEvent" ADD CONSTRAINT "PaymentProviderEvent_attemptId_shopId_fkey"
  FOREIGN KEY ("attemptId", "shopId") REFERENCES "PaymentAttempt"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE;
