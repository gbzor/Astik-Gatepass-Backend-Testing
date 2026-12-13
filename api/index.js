// Entry point on Vercel. Vercel runs this file as one serverless function and sends it every
// request (see vercel.json). On your own PC, `npm start` runs src/server.js instead.
//
// Differences from src/server.js:
//   - no app.listen(): Vercel calls the exported app for each request;
//   - no hourly sticker-expiry timer: a Vercel Cron job calls GET /api/internal/cron/daily instead;
//   - the first admin is created on the first request after each cold start (cheap: one lookup).
import { createApp } from '../src/app.js';
import { seed } from '../src/db/seed.js';

await seed();

export default createApp();
