import { createApp } from './app.js';
import { readConfig } from './config/env.js';
import { connectDatabase } from './db/client.js';
import { startEmailOutbox } from './features/notifications/outbox.js';
import { startSubscriptionLifecycle } from './features/notifications/lifecycle.js';
import { startOrderReviewLifecycle } from './features/shop/order-review-lifecycle.js';
import { startPaymentLifecycle } from './features/shop/payment-lifecycle.js';
import { startPrintLifecycle } from './features/shop/print-lifecycle.js';
import { createR2Storage, readR2Config } from './features/storage/r2.js';
const config = readConfig();
const db = connectDatabase(config.DATABASE_URL);
const r2Config = readR2Config();
const printStorage = r2Config ? createR2Storage(r2Config) : undefined;
const stopEmailOutbox = startEmailOutbox(db, config);
const stopSubscriptionLifecycle = startSubscriptionLifecycle(db);
const stopOrderReviewLifecycle = startOrderReviewLifecycle(db);
const stopPaymentLifecycle = startPaymentLifecycle(db);
const stopPrintLifecycle = startPrintLifecycle(db);
const server = createApp(config, db, printStorage).listen(config.PORT, '0.0.0.0', () =>
  console.info('RN API listening on port %d', config.PORT),
);
const shutdown = () => {
  stopEmailOutbox();
  stopSubscriptionLifecycle();
  stopOrderReviewLifecycle();
  stopPaymentLifecycle();
  stopPrintLifecycle();
  printStorage?.close?.();
  server.close(() => {
    void (db?.$disconnect() ?? Promise.resolve()).finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
