import { randomUUID, timingSafeEqual } from 'node:crypto';
import express from 'express';
import helmet from 'helmet';
import type { Config } from './config/env.js';
import { HttpError, errors, notFound } from './middleware/errors.js';
import type { PrismaClient } from '@prisma/client';
import { authRouter } from './features/auth/router.js';
import { agentRouter } from './features/agent/router.js';
import { publicShopRouter } from './features/customer/router.js';
import { shopRouter } from './features/shop/router.js';
import { adminRouter } from './features/admin/router.js';
import { healthRouter } from './routes/health.js';
import type { PrintObjectStorage } from './features/shop/browser-print.js';
import { createPrismaSuperAdminMfaService } from './features/super-admin-mfa/prisma-repository.js';
import { superAdminMfaRouter } from './features/super-admin-mfa/router.js';
import type { SuperAdminMfaService } from './features/super-admin-mfa/service.js';

export function createApp(config: Config, db?: PrismaClient, printStorage?: PrintObjectStorage, mfaOverride?: SuperAdminMfaService) {
  const app = express();
  const mfa = mfaOverride ?? (db && config.MFA_ACTIVE_KEY_VERSION && config.MFA_ENCRYPTION_KEYS && config.MFA_RECOVERY_PEPPER
    ? createPrismaSuperAdminMfaService(db, config)
    : undefined);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use((req, res, next) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      // Express exposes the matched route template here, never the request URL.
      const route = typeof req.route?.path === 'string' ? req.route.path : 'unmatched';
      console.info('http-request', {
        requestId,
        method: req.method,
        route,
        status: res.statusCode,
      });
    });
    next();
  });
  app.use('/api/v1/agent', agentRouter(db));
  app.use('/api/v1', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (config.NODE_ENV === 'production' && !['/health/live', '/health/ready'].includes(req.path)) {
      const supplied = Buffer.from(req.get('x-control-proxy-token') ?? '');
      const expected = Buffer.from(config.CONTROL_PROXY_TOKEN ?? '');
      if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
        return next(new HttpError(403, 'PROXY_AUTH_REQUIRED', 'Service access denied'));
    }
    const origin = req.get('Origin');
    if (
      (origin && origin !== config.APP_ORIGIN) ||
      (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin !== config.APP_ORIGIN)
    )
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
  app.use('/api/v1/auth', authRouter(config, db, mfa));
  app.use('/api/v1/admin', adminRouter(db, config));
  app.use('/api/v1/admin/mfa', superAdminMfaRouter(db, config, mfa));
  app.use('/api/v1/shop', shopRouter(db, printStorage));
  app.use('/api/v1/public', publicShopRouter(db, config));
  app.use(notFound);
  app.use(errors);
  return app;
}
