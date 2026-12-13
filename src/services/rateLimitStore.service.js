// Rate-limit counters kept in Postgres (table rate_limit_hits, schema.sql 10), for express-rate-limit.
//
// Why: on Vercel several copies of the server run at once and each has its own memory, so counters
// in memory would give every copy its own allowance. Counting in the shared database makes the
// limits real. One small statement per counted request.
//
// Privacy: the key (account ID, IP address, email) is stored only as a SHA-256 hash.
import { createHash } from 'node:crypto';
import { pool } from '../db/index.js';

const hash = (text) => createHash('sha256').update(text).digest('hex');

export class PostgresStore {
  // prefix keeps two limiters that happen to build the same key apart.
  constructor(prefix) {
    this.prefix = prefix;
    this.localKeys = false; // shared by every server copy
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  key(key) {
    return hash(`${this.prefix}:${key}`);
  }

  // One statement: start a new window if there's none (or it ended), otherwise count one more.
  async increment(key) {
    const { rows } = await pool.query(
      `INSERT INTO rate_limit_hits (key, hits, reset_at)
       VALUES ($1, 1, now() + make_interval(secs => $2::double precision / 1000))
       ON CONFLICT (key) DO UPDATE SET
         hits     = CASE WHEN rate_limit_hits.reset_at <= now() THEN 1 ELSE rate_limit_hits.hits + 1 END,
         reset_at = CASE WHEN rate_limit_hits.reset_at <= now() THEN EXCLUDED.reset_at ELSE rate_limit_hits.reset_at END
       RETURNING hits, reset_at`,
      [this.key(key), this.windowMs],
    );
    return { totalHits: rows[0].hits, resetTime: rows[0].reset_at };
  }

  async get(key) {
    const { rows } = await pool.query(
      'SELECT hits, reset_at FROM rate_limit_hits WHERE key = $1 AND reset_at > now()',
      [this.key(key)],
    );
    return rows[0] ? { totalHits: rows[0].hits, resetTime: rows[0].reset_at } : undefined;
  }

  // Used by skipSuccessfulRequests (only FAILED sign-ins count).
  async decrement(key) {
    await pool.query(
      'UPDATE rate_limit_hits SET hits = GREATEST(hits - 1, 0) WHERE key = $1 AND reset_at > now()',
      [this.key(key)],
    );
  }

  async resetKey(key) {
    await pool.query('DELETE FROM rate_limit_hits WHERE key = $1', [this.key(key)]);
  }
}

// Daily job: deletes counters whose window has ended. Returns how many were deleted.
export async function pruneRateLimitHits() {
  const { rowCount } = await pool.query('DELETE FROM rate_limit_hits WHERE reset_at <= now()');
  return rowCount;
}
