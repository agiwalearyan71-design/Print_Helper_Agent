-- PostgreSQL requires enum additions to commit before later migrations use them.
ALTER TYPE "OrderStatus" ADD VALUE 'expired';
