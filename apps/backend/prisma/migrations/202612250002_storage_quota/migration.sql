-- Add a single, database-locked account-wide storage quota.
CREATE TABLE "StorageQuota" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "reservedBytes" BIGINT NOT NULL DEFAULT 0,
    "storedBytes" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StorageQuota_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StorageQuota_singleton_check" CHECK ("id" = 1),
    CONSTRAINT "StorageQuota_nonnegative_check" CHECK ("reservedBytes" >= 0 AND "storedBytes" >= 0)
);

INSERT INTO "StorageQuota" ("id", "reservedBytes", "storedBytes")
VALUES (1, 0, 0);
