import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { pool } from './db.js';
import { authRouter } from './auth.js';
import { syncRouter } from './sync.js';
import { filesRouter } from './files.js';
import { liveRouter } from './live.js';
import { computersRouter } from './computers.js';
import { pushRouter } from './push.js';
import { telegramRouter } from './telegram.js';

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  // https: so the app can still be pointed at another Clearly server in Settings.
  "connect-src 'self' https:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const HELPER_FILE = path.resolve(import.meta.dirname, '../../helper/clearly-helper.mjs');

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Security headers on every response. The app has no inline scripts, so the
  // policy can forbid them; that blunts any injected markup (XSS). File
  // downloads set their own stricter policy.
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
    });
    // Over HTTPS, tell browsers to use HTTPS only from now on.
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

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
  app.use('/api/computers', computersRouter);
  app.use('/api/push', pushRouter);
  app.use('/api/telegram', telegramRouter);
  // The helper program for PCs, downloaded from Settings → Computers.
  app.get('/api/helper/clearly-helper.mjs', (_req, res) => {
    res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Disposition': 'attachment; filename="clearly-helper.mjs"', 'Cache-Control': 'no-cache' });
    res.sendFile(HELPER_FILE);
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // Serve the web app too, so one Hostinger site runs everything.
  if (config.webDir && fs.existsSync(path.join(config.webDir, 'index.html'))) {
    app.use(
      express.static(config.webDir, {
        index: false,
        setHeaders: (res, file) => {
          // Hashed assets never change; the shell and service worker must stay fresh.
          if (/[\\/]assets[\\/]/.test(file)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
          else res.set('Cache-Control', 'no-cache');
        },
      }),
    );
    app.get('/{*path}', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.webDir, 'index.html'));
    });
  }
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

