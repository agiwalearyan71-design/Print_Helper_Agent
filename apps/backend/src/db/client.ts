import { PrismaClient } from '@prisma/client';

export function connectDatabase(url: string | undefined): PrismaClient | undefined {
  return url ? new PrismaClient({ datasourceUrl: url, log: ['error'] }) : undefined;
}
