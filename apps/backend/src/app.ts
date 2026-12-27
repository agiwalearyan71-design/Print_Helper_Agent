import type { PrismaClient } from '@prisma/client';
import express from 'express';
import helmet from 'helmet';
import type { Config } from './config/env.js';
import { HttpError, errors, notFound } from './middleware/errors.js';
import { healthRouter } from './routes/health.js';

export function createApp(config: Config, db?: PrismaClient) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use('/api/v1', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('Origin');
    if (origin && origin !== config.APP_ORIGIN)
      return next(new HttpError(403, 'ORIGIN_DENIED', 'Origin not allowed'));
    if (origin) {
      res.set('Access-Control-Allow-Origin', config.APP_ORIGIN);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.vary('Origin');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/v1', healthRouter(db));
  // Fail closed until persisted authentication is connected.
  app.get(['/api/v1/auth/session', '/api/v1/admin/dashboard'], (_req, _res, next) =>
    next(new HttpError(401, 'UNAUTHENTICATED', 'Sign in required')),
  );
  app.use(notFound);
  app.use(errors);
  return app;
}
