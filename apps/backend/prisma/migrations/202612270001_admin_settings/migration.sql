CREATE TYPE "RegistrationStatus" AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE "SubscriptionStatus" AS ENUM ('active', 'paused', 'cancelled', 'expired');
CREATE TYPE "UpgradeRequestStatus" AS ENUM ('pending', 'approved', 'rejected');

ALTER TABLE "User" ADD COLUMN "email" TEXT;
ALTER TABLE "Shop" ADD COLUMN "accessEndsAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

CREATE TABLE "RegistrationRequest" (
    "id" TEXT NOT NULL,
    "shopName" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "status" "RegistrationStatus" NOT NULL DEFAULT 'pending',
    "reviewNote" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    CONSTRAINT "RegistrationRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RegistrationRequest_username_key" ON "RegistrationRequest"("username");
CREATE UNIQUE INDEX "RegistrationRequest_email_key" ON "RegistrationRequest"("email");
CREATE INDEX "RegistrationRequest_status_createdAt_idx" ON "RegistrationRequest"("status", "createdAt");
ALTER TABLE "RegistrationRequest" ADD CONSTRAINT "RegistrationRequest_reviewedById_fkey"
    FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "SubscriptionPlan" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "pricePaise" INTEGER NOT NULL,
    "durationDays" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SubscriptionPlan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SubscriptionPlan_price_nonnegative" CHECK ("pricePaise" >= 0),
    CONSTRAINT "SubscriptionPlan_duration_positive" CHECK ("durationDays" > 0)
);
CREATE UNIQUE INDEX "SubscriptionPlan_code_key" ON "SubscriptionPlan"("code");
CREATE INDEX "SubscriptionPlan_active_pricePaise_idx" ON "SubscriptionPlan"("active", "pricePaise");
ALTER TABLE "SubscriptionPlan" ADD COLUMN "features" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Subscription" ADD COLUMN "pricePaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Subscription" ADD COLUMN "features" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Subscription" ADD COLUMN "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Subscription" ALTER COLUMN "status" TYPE "SubscriptionStatus" USING
  (CASE LOWER("status") WHEN 'active' THEN 'active' WHEN 'paused' THEN 'paused' WHEN 'cancelled' THEN 'cancelled' ELSE 'expired' END)::"SubscriptionStatus";
ALTER TABLE "Subscription" ALTER COLUMN "status" SET DEFAULT 'active';
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_price_nonnegative" CHECK ("pricePaise" >= 0);

CREATE TABLE "UpgradeRequest" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" "UpgradeRequestStatus" NOT NULL DEFAULT 'pending',
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    CONSTRAINT "UpgradeRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UpgradeRequest_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "UpgradeRequest_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SubscriptionPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "UpgradeRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "UpgradeRequest_shopId_status_createdAt_idx" ON "UpgradeRequest"("shopId", "status", "createdAt");
CREATE INDEX "UpgradeRequest_status_createdAt_idx" ON "UpgradeRequest"("status", "createdAt");

CREATE TABLE "ShopProfile" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL DEFAULT '',
    "contactPhone" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ShopProfile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ShopProfile_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ShopProfile_shopId_key" ON "ShopProfile"("shopId");
