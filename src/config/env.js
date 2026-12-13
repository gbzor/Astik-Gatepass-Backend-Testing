// Reads settings from environment variables (.env) once, checks them, and
// exports a frozen object. The app refuses to start if the secret is missing or weak.
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CRON_SECRET_MIN_LENGTH,
  DB_POOL_MAX_CONNECTIONS,
  DB_POOL_MAX_LIMIT,
  JWT_SECRET_MIN_LENGTH,
  RATE_LIMIT_STORE,
  RATE_LIMIT_STORES,
  STORAGE_DRIVER,
  STORAGE_DRIVERS,
  SMS_PROVIDER,
  SMS_PROVIDERS,
  STICKER_QR_SECRET_MIN_LENGTH,
  TRUST_PROXY_MAX_HOPS,
} from './constants.js';

// TRUST_PROXY: how many proxies sit in front of the API, so rate limits see the visitor's real IP.
//   false / empty = none (running on your own PC)
//   true or 1     = one (Vercel, Render, Railway, Nginx)
//   2             = two (e.g. Netlify forwarding /api to Render)
// Too high lets visitors fake their IP; too low makes every visitor look like the proxy.
export function parseTrustProxy(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === '' || v === 'false' || v === '0') return 0;
  if (v === 'true') return 1;
  const hops = Number(v);
  if (!Number.isInteger(hops) || hops < 0 || hops > TRUST_PROXY_MAX_HOPS) {
    throw new Error(`TRUST_PROXY must be false, true or a number from 0 to ${TRUST_PROXY_MAX_HOPS} (got "${value}").`);
  }
  return hops;
}

function list(name, fallback) {
  return (process.env[name] || fallback)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || jwtSecret.length < JWT_SECRET_MIN_LENGTH) {
  throw new Error(`JWT_SECRET is missing or shorter than ${JWT_SECRET_MIN_LENGTH} characters. Copy .env.example to .env and fill it in.`);
}

// The database connection string (Supabase/Neon). Without it nothing can be saved.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is missing. Copy it from your Supabase/Neon dashboard into .env (see .env.example).');
}

const isProd = process.env.NODE_ENV === 'production';

// Signs the sticker QR codes (utils/stickerQr.js). Keep it the same for as long as printed stickers
// are in use: changing it makes every printed QR code invalid. In production it must be set on its
// own; in development it is derived from JWT_SECRET so nothing extra has to be configured.
const qrSecretSetting = process.env.STICKER_QR_SECRET;
if (qrSecretSetting && qrSecretSetting.length < STICKER_QR_SECRET_MIN_LENGTH) {
  throw new Error(`STICKER_QR_SECRET is shorter than ${STICKER_QR_SECRET_MIN_LENGTH} characters.`);
}
if (isProd && !qrSecretSetting) {
  throw new Error('STICKER_QR_SECRET is missing. In production, set it to its own long random secret (see .env.example).');
}
const stickerQrSecret = qrSecretSetting
  || createHmac('sha256', jwtSecret).update('astik-sticker-qr-dev').digest('hex');

// SMS provider: a typo would silently stop every SMS, so refuse to start instead.
const smsProvider = (process.env.SMS_PROVIDER || SMS_PROVIDER.CONSOLE).trim().toLowerCase();
if (!SMS_PROVIDERS.includes(smsProvider)) {
  throw new Error(`SMS_PROVIDER must be one of: ${SMS_PROVIDERS.join(', ')} (got "${process.env.SMS_PROVIDER}").`);
}

// In production the frontend's real address must be set; the localhost default is for development only.
if (isProd && !process.env.CORS_ORIGINS) {
  throw new Error('CORS_ORIGINS is missing. In production, set it to the real frontend URL (https://...).');
}

// Vercel sets VERCEL=1 on its servers. There the file system is read-only and short-lived, and
// several copies of the server run at once, so some settings become required (checked below).
const onVercel = Boolean(process.env.VERCEL);

// One of a fixed list of words, or the default. A typo stops the server instead of being ignored.
function choice(name, allowed, fallback) {
  const value = (process.env[name] || fallback).trim().toLowerCase();
  if (!allowed.includes(value)) {
    throw new Error(`${name} must be one of: ${allowed.join(', ')} (got "${process.env[name]}").`);
  }
  return value;
}

// Uploaded documents: a local folder while developing, a PRIVATE Supabase Storage bucket when deployed.
const storageDriver = choice('STORAGE_DRIVER', STORAGE_DRIVERS, STORAGE_DRIVER.LOCAL);
const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const supabaseServiceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
if (storageDriver === STORAGE_DRIVER.SUPABASE) {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl)) {
    throw new Error('SUPABASE_URL must look like https://<project>.supabase.co (Supabase > Project Settings > API).');
  }
  if (!supabaseServiceRoleKey) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is missing (Supabase > Project Settings > API). Keep it secret.');
  }
}
const storageBucket = (process.env.SUPABASE_STORAGE_BUCKET || 'application-documents').trim();
if (!/^[a-z0-9][a-z0-9_-]{2,62}$/.test(storageBucket)) {
  throw new Error('SUPABASE_STORAGE_BUCKET must be 3-63 lowercase letters, numbers, hyphens or underscores.');
}
if (onVercel && storageDriver !== STORAGE_DRIVER.SUPABASE) {
  throw new Error('On Vercel, set STORAGE_DRIVER=supabase: files saved on a Vercel server disappear.');
}

// Rate-limit counters: shared in the database when several server copies run (production).
const rateLimitStore = choice(
  'RATE_LIMIT_STORE',
  RATE_LIMIT_STORES,
  isProd ? RATE_LIMIT_STORE.POSTGRES : RATE_LIMIT_STORE.MEMORY,
);
if (onVercel && rateLimitStore !== RATE_LIMIT_STORE.POSTGRES) {
  throw new Error('On Vercel, RATE_LIMIT_STORE must be postgres: each server copy has its own memory.');
}

// Protects the daily scheduled job (GET /api/internal/cron/daily). Vercel Cron sends it.
const cronSecret = process.env.CRON_SECRET || '';
if (cronSecret && cronSecret.length < CRON_SECRET_MIN_LENGTH) {
  throw new Error(`CRON_SECRET is shorter than ${CRON_SECRET_MIN_LENGTH} characters.`);
}
if (onVercel && !cronSecret) {
  throw new Error('CRON_SECRET is missing. On Vercel it protects the daily sticker-expiry job (see .env.example).');
}

// Database connections per server copy. Small on Vercel, where many copies may run at once.
const dbPoolMax = process.env.DB_POOL_MAX ? Number(process.env.DB_POOL_MAX) : DB_POOL_MAX_CONNECTIONS;
if (!Number.isInteger(dbPoolMax) || dbPoolMax < 1 || dbPoolMax > DB_POOL_MAX_LIMIT) {
  throw new Error(`DB_POOL_MAX must be a whole number from 1 to ${DB_POOL_MAX_LIMIT} (got "${process.env.DB_POOL_MAX}").`);
}

// Supabase's database certificate is signed by Supabase's own authority, so Node can't check it
// without that certificate. Paste the PEM text (Supabase > Database settings > SSL) here. Neon doesn't need it.
// A typed backslash-n ("\n" as two characters) becomes a real line break, for hosts that keep
// values on one line.
const databaseCaCert = (process.env.DATABASE_CA_CERT || '').replace(/\\n/g, '\n').trim();
if (databaseCaCert && !databaseCaCert.includes('BEGIN CERTIFICATE')) {
  throw new Error('DATABASE_CA_CERT must be the certificate text starting with -----BEGIN CERTIFICATE-----.');
}

export const env = Object.freeze({
  isProd,
  port: Number(process.env.PORT) || 3000,
  // Only these frontend origins may call the API with cookies.
  corsOrigins: list('CORS_ORIGINS', 'http://localhost:5500,http://127.0.0.1:5500'),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY), // number of proxy hops (0 = none)

  onVercel,

  databaseUrl,
  databaseCaCert, // '' = use the system's trusted certificate authorities
  dbPoolMax,

  rateLimitStore,
  cronSecret, // '' = the scheduled-job route is switched off

  // Uploaded application documents (services/storage.service.js).
  storage: Object.freeze({
    driver: storageDriver,
    // Local driver only. Outside the code folders and listed in .gitignore.
    // Tests use a throwaway folder in the system temp directory instead.
    localDir: process.env.UPLOAD_DIR
      || (process.env.NODE_ENV === 'test' ? join(tmpdir(), 'astik-test-uploads') : 'uploads'),
    supabaseUrl,
    supabaseServiceRoleKey,
    bucket: storageBucket, // must be a PRIVATE bucket
  }),

  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',

  stickerQrSecret,

  // Sign-ups must use a school email (subdomains such as gbox.adnu.edu.ph are allowed).
  allowedEmailDomains: list('ALLOWED_EMAIL_DOMAINS', 'adnu.edu.ph'),

  seedAdmin: Object.freeze({
    email: (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase(),
    password: process.env.SEED_ADMIN_PASSWORD || '',
  }),

  // Email notifications via SMTP (e.g. Brevo or Gmail App Password).
  // If host is empty, emails will print to the console during development.
  smtp: Object.freeze({
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'Astik Gate Pass <noreply@adnu.edu.ph>',
  }),

  // SMS notifications. Defaults to 'console' provider for free local development.
  sms: Object.freeze({
    provider: smsProvider, // checked above
    apiUrl: process.env.SMS_API_URL || '',
    apiKey: process.env.SMS_API_KEY || '',
    from: process.env.SMS_FROM || '',
  }),
});
