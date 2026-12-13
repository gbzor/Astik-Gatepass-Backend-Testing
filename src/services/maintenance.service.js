// MAINTENANCE SERVICE: housekeeping that runs on a schedule.
//   - On your PC (npm start): sticker expiry every hour (server.js).
//   - On Vercel: everything below once a day, through GET /api/internal/cron/daily (vercel.json).
//     Vercel's free plan allows cron jobs at most once a day. That's enough: the gate checks a
//     sticker's expiry date on every scan, so a lapsed sticker is refused even before this runs.
// Renewal reminders are NOT sent here: they stay a manual admin action (POST /sticker-applications/reminders),
// because a daily run would remind the same person every day inside the reminder window.
import { expireStickers } from './stickers.service.js';
import { pruneRevokedTokens } from './revokedTokens.service.js';
import { pruneRateLimitHits } from './rateLimitStore.service.js';

export async function runDailyJobs() {
  const expiredStickers = await expireStickers();
  const prunedTokens = await pruneRevokedTokens();
  const prunedRateLimits = await pruneRateLimitHits();
  console.log(`[cron] daily: ${expiredStickers} sticker(s) expired, ${prunedTokens} old token(s) and `
    + `${prunedRateLimits} old rate-limit counter(s) removed.`);
  return { expiredStickers, prunedTokens, prunedRateLimits };
}
