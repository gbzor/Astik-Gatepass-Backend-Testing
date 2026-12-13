// Login tokens that were signed out before they expired.
//
// A JWT stays valid until it expires, even after logout. The ID (jti) of every signed-out token is
// kept until its expiry time, so a copied token stops working at once.
//
// Two copies of the list:
//   - the database table revoked_tokens (schema.sql 9): the real list. It is shared by every server
//     copy (Vercel runs several at once) and survives restarts.
//   - a small in-memory copy of the tokens signed out on THIS server copy: a free, instant answer
//     for the rate limiter, which runs on every request and must not read the database.
// requireAuth always checks the database, so a signed-out token is refused everywhere.
import { pool } from '../db/index.js';

const local = new Map(); // jti -> expiry time in ms

// Drops entries whose token has expired anyway, so the memory copy never grows without limit.
function prune(now) {
  for (const [jti, expiresAt] of local) {
    if (expiresAt <= now) local.delete(jti);
  }
}

// expSeconds is the token's `exp` claim (seconds since 1970).
export async function revokeToken(jti, expSeconds) {
  const now = Date.now();
  prune(now);
  const expiresAt = expSeconds * 1000;
  if (!jti || expiresAt <= now) return;
  local.set(jti, expiresAt);
  await pool.query(
    'INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, $2) ON CONFLICT (jti) DO NOTHING',
    [jti, new Date(expiresAt)],
  );
}

// Memory only: was this token signed out on this server copy? (Rate limiter; never waits.)
export function isTokenRevokedLocally(jti) {
  return local.has(jti);
}

// The full check (requireAuth): this copy's memory first, then the shared database list.
export async function isTokenRevoked(jti) {
  if (local.has(jti)) return true;
  const { rows } = await pool.query('SELECT 1 FROM revoked_tokens WHERE jti = $1 AND expires_at > now()', [jti]);
  return rows.length > 0;
}

// Daily job: deletes entries whose tokens have expired anyway. Returns how many were deleted.
export async function pruneRevokedTokens() {
  prune(Date.now());
  const { rowCount } = await pool.query('DELETE FROM revoked_tokens WHERE expires_at <= now()');
  return rowCount;
}
