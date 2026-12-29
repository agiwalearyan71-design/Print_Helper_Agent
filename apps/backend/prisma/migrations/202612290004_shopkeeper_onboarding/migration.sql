-- Shopkeeper-owned setup state. Provider secrets are intentionally not stored here.
CREATE TABLE "ShopPricingSettings" (
  "shopId" TEXT NOT NULL,
  "minimumOrderPaise" INTEGER NOT NULL DEFAULT 0,
  "serviceChargePaise" INTEGER NOT NULL DEFAULT 0,
  "updatedById" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopPricingSettings_pkey" PRIMARY KEY ("shopId"),
  CONSTRAINT "ShopPricingSettings_minimum_check" CHECK ("minimumOrderPaise" >= 0),
  CONSTRAINT "ShopPricingSettings_service_check" CHECK ("serviceChargePaise" >= 0)
);
ALTER TABLE "ShopPricingSettings" ADD CONSTRAINT "ShopPricingSettings_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ShopPricingSettings_updatedById_shopId_fkey"
  FOREIGN KEY ("updatedById", "shopId") REFERENCES "User"("id", "shopId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ShopPaymentPolicy"
  ADD COLUMN "upiVpa" TEXT,
  ADD COLUMN "upiPayeeName" TEXT,
  ADD COLUMN "onlineProvider" TEXT,
  ADD COLUMN "onlineSetupStatus" TEXT NOT NULL DEFAULT 'disconnected';
ALTER TABLE "ShopPaymentPolicy" ADD CONSTRAINT "ShopPaymentPolicy_setup_status_check"
  CHECK ("onlineSetupStatus" IN ('disconnected', 'pending', 'connected'));
ALTER TABLE "ShopPaymentPolicy" ADD CONSTRAINT "ShopPaymentPolicy_upi_config_check"
  CHECK (("upiEnabled" = FALSE) OR ("upiVpa" IS NOT NULL AND length(trim("upiVpa")) BETWEEN 3 AND 255 AND "upiPayeeName" IS NOT NULL AND length(trim("upiPayeeName")) BETWEEN 1 AND 100));
