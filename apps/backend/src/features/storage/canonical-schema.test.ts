import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');
const migration = readFileSync(
  resolve(process.cwd(), 'prisma/migrations/202612280001_document_intake/migration.sql'),
  'utf8',
);

describe('Stage 1 canonical schema contract', () => {
  it('preserves legacy storage and payment fields and FileStatus values', () => {
    expect(schema).toMatch(/enum FileStatus\s*\{\s*uploaded\s+deleted\s+pending\s+failed\s*\}/);
    expect(schema).toMatch(/objectKey\s+String\s+@unique/);
    expect(schema).toMatch(/bytes\s+Int\s*\n\s*status\s+FileStatus/);
    expect(schema).toMatch(/deleteAfter\s+DateTime\?/);
    expect(schema).toMatch(/amountPaise\s+Int/);
    expect(schema).toMatch(/paidAt\s+DateTime\?/);
    expect(migration).not.toMatch(/ALTER TYPE\s+"FileStatus"/i);
  });

  it('defaults legacy and new files to pending security with required evidence for passed state', () => {
    expect(schema).toMatch(/securityStatus\s+FileSecurityStatus\s+@default\(pending\)/);
    expect(migration).toMatch(/"securityStatus" "FileSecurityStatus" NOT NULL DEFAULT 'pending'/);
    expect(migration).toMatch(/"securityStatus" <> 'passed'[\s\S]*"securityCheckedAt" IS NOT NULL[\s\S]*"normalizedKey" IS NOT NULL/);
  });

  it('stores an expiring, hashed, consumable session with bounded byte metadata', () => {
    expect(schema).toMatch(/tokenHash\s+String\s+@unique\s+@db\.Char\(64\)/);
    expect(schema).toMatch(/expiresAt\s+DateTime/);
    expect(schema).toMatch(/consumedAt\s+DateTime\?/);
    expect(migration).toMatch(/"tokenHash" ~ '\^\[0-9a-f\]\{64\}\$'/);
    expect(migration).toMatch(/"expectedBytes" > 0 AND "expectedBytes" <= 26214400/);
    expect(migration).toMatch(/"receivedBytes" <= "expectedBytes"/);
    expect(migration).toMatch(/"status" <> 'completed'[\s\S]*"consumedAt" IS NOT NULL/);
  });

  it('binds sessions and optional files to the same order and shop', () => {
    expect(schema).toMatch(/references:\s*\[id, shopId\]/);
    expect(schema).toMatch(/references:\s*\[id, orderId\]/);
    expect(schema).toMatch(/@@unique\(\[uploadSessionId, orderId\]\)/);
    expect(migration).toMatch(/CREATE UNIQUE INDEX \"PrintFile_uploadSessionId_orderId_key\" ON \"PrintFile\"\(\"uploadSessionId\", \"orderId\"\)/);
    expect(migration).toMatch(/FOREIGN KEY \("orderId", "shopId"\) REFERENCES "PrintOrder"\("id", "shopId"\)/);
    expect(migration).toMatch(/FOREIGN KEY \("uploadSessionId", "orderId"\) REFERENCES "UploadSession"\("id", "orderId"\)/);
  });

  it('keeps new file metadata nullable for legacy rows and constrains supplied values', () => {
    expect(migration).toMatch(/ADD COLUMN "originalName" TEXT/);
    expect(migration).toMatch(/ADD COLUMN "detectedContentType" TEXT/);
    expect(migration).toMatch(/ADD COLUMN "sha256" CHAR\(64\)/);
    expect(migration).toMatch(/"sha256" IS NULL OR "sha256" ~/);
    expect(migration).toMatch(/"pageCount" IS NULL OR "pageCount" > 0/);
  });
});
