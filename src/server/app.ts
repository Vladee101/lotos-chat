import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { verifyOrigin } from './auth.js';
import { config } from './config.js';
import { pool } from './db/index.js';
import { correlation, errorHandler, notFound } from './http.js';
import { pushRouter } from './push.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { conversationsRouter } from './routes/conversations.js';
import { integrationsRouter } from './routes/integrations.js';
import { usersRouter } from './routes/users.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
  }));
  app.use(express.json({ limit: '32kb' }));
  app.use(correlation);
  app.use((req, res, next) => {
    res.on('finish', () => {
      console.log(JSON.stringify({
        time: new Date().toISOString(),
        correlation_id: req.correlationId,
        user_id: req.user?.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
      }));
    });
    next();
  });
  app.get('/health', async (_req, res, next) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok', database: 'up' });
    } catch (error) {
      next(error);
    }
  });
  app.use('/api/v1', verifyOrigin);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/push', pushRouter);
  app.use('/api/v1/users', usersRouter);
  app.use('/api/v1/conversations', conversationsRouter);
  app.use('/api/v1/integrations/bplus', integrationsRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api', notFound);

  if (config.env === 'production' || process.env.SERVE_CLIENT === 'true') {
    const clientDir = path.resolve(currentDir, '../client');
    app.use(express.static(clientDir, {
      index: false,
      maxAge: config.env === 'production' ? '1h' : 0,
      setHeaders: (res, filePath) => {
        if (['index.html', 'sw.js', 'manifest.webmanifest', 'offline.html', 'offline.css'].includes(path.basename(filePath))) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }
  app.use(errorHandler);
  return app;
}
