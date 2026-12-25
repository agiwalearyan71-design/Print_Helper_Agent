import type { Prisma, PrismaClient } from '@prisma/client';
export type CleanupDatabase = Pick<PrismaClient, '$transaction' | 'printFile'>;
