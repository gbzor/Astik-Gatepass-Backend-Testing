// Work that continues after the HTTP reply (sticker emails/SMS, announcements).
//
// On Vercel a function may be FROZEN as soon as its reply is sent, so a promise still running
// (for example an email half-sent) could simply never finish. waitUntil() from @vercel/functions
// tells Vercel to keep the function alive until the promise settles (up to maxDuration, 300 s in
// vercel.json). On a normal PC the process keeps running anyway, so only the .catch() matters.
import { waitUntil } from '@vercel/functions';
import { maskContacts } from './mask.js';

export function runInBackground(promise, label) {
  const guarded = Promise.resolve(promise).catch((err) => {
    // Provider errors often repeat the phone number or email address: mask them before logging.
    console.error(`[background] ${label} failed: ${maskContacts(String(err?.message ?? err))}`);
  });
  if (process.env.VERCEL) waitUntil(guarded);
}
