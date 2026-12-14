import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { pool } from './db.js';
import { authRouter } from './auth.js';
import { syncRouter } from './sync.js';
import { filesRouter } from './files.js';
import { liveRouter } from './live.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const allowAll = config.corsOrigins.includes('*');
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || allowAll || config.corsOrigins.includes(origin)),
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Clearly-Device'],
      maxAge: 86400,
    }),
  );
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true, app: 'clearly', mail: config.mail.enabled ? config.mail.address : null });
  });
  app.use('/api/auth', authRouter);
  app.use('/api/sync', syncRouter);
  app.use('/api/attachments', filesRouter);
  app.use('/api/live', liveRouter);

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File is too large' });
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Server error' : err.message });
  });
  return app;
}

