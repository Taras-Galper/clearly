import 'dotenv/config';
import path from 'node:path';

const env = process.env;

function bool(v, dflt = false) {
  if (v === undefined || v === '') return dflt;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

export const config = {
  port: Number(env.PORT || 3000),
  db: {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'clearly',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'clearly',
  },
  corsOrigins: (env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  uploadDir: path.resolve(env.UPLOAD_DIR || './uploads'),
  // Built web app to serve from the same address (blank to serve the API only).
  webDir: env.WEB_DIR === undefined ? path.resolve(import.meta.dirname, '../../web/dist') : env.WEB_DIR,
  maxUploadBytes: Number(env.MAX_UPLOAD_MB || 50) * 1024 * 1024,
  mail: {
    enabled: bool(env.MAIL_ENABLED),
    address: env.MAIL_ADDRESS || '',
    imapHost: env.IMAP_HOST || '',
    imapPort: Number(env.IMAP_PORT || 993),
    imapUser: env.IMAP_USER || '',
    imapPassword: env.IMAP_PASSWORD || '',
    pollSeconds: Number(env.MAIL_POLL_SECONDS || 60),
  },
};
