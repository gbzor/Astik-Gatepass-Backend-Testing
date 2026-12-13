import { env } from './config/env.js';
import { createApp } from './app.js';
import { seed } from './db/seed.js';
import { closeDatabase } from './services/database.service.js';
import { closeAllStreams } from './services/parkingLive.service.js';
import { startStickerExpiryJob } from './services/stickers.service.js';
import { STICKER_EXPIRY_JOB_INTERVAL_MS } from './config/constants.js';

await seed();

const server = createApp().listen(env.port, () => {
  console.log(`Astik Gate Pass API running at http://localhost:${env.port}/api`);
});

// Lapsed approved stickers become 'expired' at start and then every hour.
const stopStickerExpiryJob = startStickerExpiryJob(STICKER_EXPIRY_JOB_INTERVAL_MS);

// Finish open requests before stopping (Ctrl+C or a host restart).
// Live map connections never finish by themselves, so they are closed first; browsers reconnect.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    closeAllStreams();
    server.close(async () => {
      stopStickerExpiryJob();
      await closeDatabase(); // release database connections cleanly
      process.exit(0);
    });
  });
}
