// Scheduled jobs. Vercel Cron calls GET /api/internal/cron/daily once a day (vercel.json) and sends
// "Authorization: Bearer <CRON_SECRET>". Nobody else may run it: the route is switched off (404)
// when CRON_SECRET isn't set, and a wrong or missing secret gets 401.
import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { runDailyJobs } from '../services/maintenance.service.js';

// Compares hashes, so the check takes the same time however much of the secret is right.
const digest = (text) => createHash('sha256').update(text).digest();

export function requireCronSecret(req, res, next) {
  if (!env.cronSecret) throw new HttpError(404, 'Not found.');
  const given = String(req.get('authorization') ?? '');
  if (!timingSafeEqual(digest(given), digest(`Bearer ${env.cronSecret}`))) {
    throw new HttpError(401, 'Not allowed.');
  }
  next();
}

// GET /api/internal/cron/daily
export async function daily(req, res) {
  res.json({ result: await runDailyJobs() });
}
