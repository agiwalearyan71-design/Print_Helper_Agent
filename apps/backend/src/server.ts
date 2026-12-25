import { createApp } from './app.js';
import { readConfig } from './config/env.js';
const config = readConfig();
const server = createApp(config).listen(config.PORT, () =>
  console.info('RN API listening on port %d', config.PORT),
);
const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
