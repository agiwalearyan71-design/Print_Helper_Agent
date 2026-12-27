import { createApp } from './app.js';
import { readConfig } from './config/env.js';
import { connectDatabase } from './db/client.js';
const config = readConfig();
const db = connectDatabase(config.DATABASE_URL);
const server = createApp(config, db).listen(config.PORT, () =>
  console.info('RN API listening on port %d', config.PORT),
);
const shutdown = () => {
  server.close(() => {
    void (db?.$disconnect() ?? Promise.resolve()).finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
