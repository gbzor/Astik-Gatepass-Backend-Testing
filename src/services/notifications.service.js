// CENTRALIZED NOTIFICATION SERVICE: manages delivery, history, status tracking, retries, and deduplication.
//
// Layers: routes -> controllers -> services -> db.
// All email and SMS notifications dispatched by the system route through this centralized manager.
// Ensures every notification is tracked (pending -> sent / failed), retried on transient failures,
// and deduplicated to prevent spamming users.
//
// Storage: the notification_history table (src/db/schema.sql) is the source of truth, so the admin's
// history, statistics and the duplicate check survive a server restart. A small in-memory cache
// (at most NOTIFICATION_MEMORY_MAX records, oldest dropped first) answers recent look-ups quickly
// and keeps notifications working if the table is missing (e.g. `npm run db:migrate` not run yet):
// then a warning is printed once and only the cache is used.
import { randomUUID } from 'node:crypto';
import {
  NOTIFICATION_CHANNEL,
  NOTIFICATION_DEDUP_WINDOW_MS,
  NOTIFICATION_ERROR_MAX_LENGTH,
  NOTIFICATION_MAX_RETRIES,
  NOTIFICATION_MEMORY_MAX,
  NOTIFICATION_RETRY_DELAY_MS,
  NOTIFICATION_STATUS,
  PAGE_SIZE_DEFAULT,
  PAGE_SIZE_MAX,
} from '../config/constants.js';
import { pool } from '../db/index.js';
import { HttpError } from '../utils/httpError.js';
import { maskContacts, maskRecipient } from '../utils/mask.js';
import { likePattern } from '../utils/sql.js';
import { sendEmail } from './email.service.js';
import { sendSms } from './sms.service.js';

// ─── Storage ─────────────────────────────────────────────────────────────────

const memory = new Map(); // id -> record, oldest first (Map keeps insertion order)
let memoryOnly = false; // tests switch this on so they never touch a shared database
let warnedNoTable = false;

// Keeps a record in the bounded cache (most recent last).
function remember(record) {
  memory.delete(record.id);
  memory.set(record.id, { ...record });
  while (memory.size > NOTIFICATION_MEMORY_MAX) memory.delete(memory.keys().next().value);
}

// Runs a query on notification_history. Returns null (instead of throwing) when the database can't
// be used, so a notification is never lost or crashes a request because of storage.
async function historyQuery(sql, params) {
  if (memoryOnly) return null;
  try {
    return await pool.query(sql, params);
  } catch (err) {
    if (!warnedNoTable) {
      warnedNoTable = true;
      console.warn('[notify] notification_history is unavailable, so history is kept in memory only. '
        + `Run "npm run db:migrate". (${err.message})`);
    }
    return null;
  }
}

const HISTORY_COLUMNS = `id, recipient, channel, status, subject, message, deduplication_key AS "deduplicationKey",
       attempts, error, created_at AS "createdAt", sent_at AS "sentAt", failed_at AS "failedAt"`;

// Dates from the database arrive as Date objects; the API sends ISO text like the cache does.
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
function fromRow(row) {
  return { ...row, createdAt: iso(row.createdAt), sentAt: iso(row.sentAt), failedAt: iso(row.failedAt) };
}

// Saves (or updates) a notification in the cache and the database.
async function persistRecord(record) {
  remember(record);
  await historyQuery(
    `INSERT INTO notification_history (id, recipient, channel, status, subject, message, deduplication_key,
                                       attempts, error, created_at, sent_at, failed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (id) DO UPDATE
     SET status = EXCLUDED.status,
         attempts = EXCLUDED.attempts,
         error = EXCLUDED.error,
         sent_at = EXCLUDED.sent_at,
         failed_at = EXCLUDED.failed_at`,
    [
      record.id,
      record.recipient,
      record.channel,
      record.status,
      record.subject ?? null,
      record.message ?? null,
      record.deduplicationKey ?? null,
      record.attempts,
      record.error ?? null,
      record.createdAt,
      record.sentAt ?? null,
      record.failedAt ?? null,
    ],
  );
}

// Provider errors can repeat the recipient's address or number: mask them and keep them short.
const safeError = (message) => maskContacts(message, NOTIFICATION_ERROR_MAX_LENGTH);

// Finds an identical notification sent or queued within the deduplication window, in the cache
// first and then in the database (so a restart doesn't cause duplicate messages).
async function findRecentDuplicate(deduplicationKey, windowMs = NOTIFICATION_DEDUP_WINDOW_MS) {
  if (!deduplicationKey) return null;
  const since = Date.now() - windowMs;
  const active = [NOTIFICATION_STATUS.SENT, NOTIFICATION_STATUS.PENDING];
  for (const record of memory.values()) {
    if (record.deduplicationKey === deduplicationKey
      && new Date(record.createdAt).getTime() >= since
      && active.includes(record.status)) {
      return record;
    }
  }
  const result = await historyQuery(
    `SELECT ${HISTORY_COLUMNS} FROM notification_history
      WHERE deduplication_key = $1 AND created_at >= $2 AND status = ANY($3::text[])
      ORDER BY created_at DESC LIMIT 1`,
    [deduplicationKey, new Date(since), active],
  );
  return result?.rows[0] ? fromRow(result.rows[0]) : null;
}

// ─── Delivery ────────────────────────────────────────────────────────────────

// Default provider router. Can be overridden in tests via the `deliver` option.
async function defaultDeliver({ channel, recipient, subject, text, html }) {
  if (channel === NOTIFICATION_CHANNEL.EMAIL) {
    return sendEmail({ to: recipient, subject, text, html });
  }
  return sendSms({ to: recipient, message: text });
}

// Dispatches a notification with deduplication, status tracking, and exponential retry.
export async function dispatchNotification({
  channel,
  recipient,
  subject = null,
  text = '',
  html = null,
  metadata = null,
  deduplicationKey = null,
  maxRetries = NOTIFICATION_MAX_RETRIES,
  retryDelayMs = NOTIFICATION_RETRY_DELAY_MS,
  deliver = defaultDeliver,
}) {
  if (!recipient) {
    return { success: false, error: 'Recipient is required' };
  }

  // 1. Prevent duplicate notifications
  const duplicate = await findRecentDuplicate(deduplicationKey);
  if (duplicate) {
    console.warn(`[notify] Duplicate notification to ${maskRecipient(recipient)} suppressed.`);
    return {
      duplicate: true,
      suppressed: true,
      existingId: duplicate.id,
      status: duplicate.status,
    };
  }

  // 2. Track initial PENDING status in notification history
  const record = {
    id: randomUUID(),
    recipient,
    channel,
    status: NOTIFICATION_STATUS.PENDING,
    subject,
    message: text || subject || '',
    deduplicationKey,
    metadata,
    attempts: 0,
    error: null,
    createdAt: new Date().toISOString(),
    sentAt: null,
    failedAt: null,
  };

  await persistRecord(record);

  // 3. Error handling and retry mechanism
  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    record.attempts = attempt;
    try {
      const res = await deliver({ channel, recipient, subject, text, html, attempt });

      if (res && res.success) {
        record.status = NOTIFICATION_STATUS.SENT;
        record.sentAt = new Date().toISOString();
        record.error = null;
        await persistRecord(record);
        return {
          success: true,
          status: record.status,
          id: record.id,
          attempts: attempt,
        };
      }

      lastError = safeError(res?.error || 'Delivery rejected by provider');
    } catch (err) {
      lastError = safeError(err.message || 'Transient network error');
    }

    // Delay before retry if more attempts remain
    if (attempt < maxRetries) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }

  // 4. Mark permanently FAILED after retries are exhausted
  record.status = NOTIFICATION_STATUS.FAILED;
  record.failedAt = new Date().toISOString();
  record.error = lastError;
  await persistRecord(record);

  console.error(`[notify] Notification ${record.id} (${channel}) to ${maskRecipient(recipient)} permanently failed `
    + `after ${maxRetries} attempts: ${lastError}`);
  return {
    success: false,
    status: record.status,
    id: record.id,
    attempts: maxRetries,
    error: lastError,
  };
}

// Convenience wrapper for sending email through the centralized service.
export async function dispatchEmail({
  to, subject, text, html, deduplicationKey, metadata, maxRetries, retryDelayMs, deliver,
}) {
  return dispatchNotification({
    channel: NOTIFICATION_CHANNEL.EMAIL,
    recipient: to,
    subject,
    text,
    html,
    deduplicationKey,
    metadata,
    maxRetries,
    retryDelayMs,
    deliver,
  });
}

// Convenience wrapper for sending SMS through the centralized service.
export async function dispatchSms({
  to, message, deduplicationKey, metadata, maxRetries, retryDelayMs, deliver,
}) {
  return dispatchNotification({
    channel: NOTIFICATION_CHANNEL.SMS,
    recipient: to,
    text: message,
    deduplicationKey,
    metadata,
    maxRetries,
    retryDelayMs,
    deliver,
  });
}

// ─── History for the admin ───────────────────────────────────────────────────

// Lists notification history with filtering and pagination, newest first.
export async function listNotifications({
  status,
  channel,
  recipient,
  page = 1,
  limit = PAGE_SIZE_DEFAULT,
} = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || PAGE_SIZE_DEFAULT), PAGE_SIZE_MAX);
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;

  const params = [];
  const where = [];
  const add = (v) => `$${params.push(v)}`;
  if (status) where.push(`status = ${add(status)}`);
  if (channel) where.push(`channel = ${add(channel)}`);
  // % and _ in the search text are matched literally (likePattern escapes them).
  if (recipient) where.push(`recipient ILIKE ${add(likePattern(recipient))}`);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const countRes = await historyQuery(`SELECT count(*)::int AS total FROM notification_history ${whereSql}`, params);
  if (countRes) {
    const rowsRes = await historyQuery(
      `SELECT ${HISTORY_COLUMNS} FROM notification_history ${whereSql}
        ORDER BY created_at DESC, id
        LIMIT ${add(safeLimit)} OFFSET ${add(offset)}`,
      params,
    );
    if (rowsRes) {
      return {
        notifications: rowsRes.rows.map(fromRow), total: countRes.rows[0].total, page: safePage, limit: safeLimit,
      };
    }
  }

  // Cache only (database unavailable).
  let items = Array.from(memory.values());
  if (status) items = items.filter((n) => n.status === status);
  if (channel) items = items.filter((n) => n.channel === channel);
  if (recipient) {
    const q = recipient.toLowerCase();
    items = items.filter((n) => n.recipient?.toLowerCase().includes(q));
  }
  items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return {
    notifications: items.slice(offset, offset + safeLimit),
    total: items.length,
    page: safePage,
    limit: safeLimit,
  };
}

// Retrieves details of a specific notification by ID.
export async function getNotificationById(id) {
  const cached = memory.get(id);
  if (cached) return { ...cached };
  const result = await historyQuery(`SELECT ${HISTORY_COLUMNS} FROM notification_history WHERE id = $1`, [id]);
  if (result?.rows[0]) return fromRow(result.rows[0]);
  throw new HttpError(404, 'Notification not found.');
}

// Returns summary statistics of all tracked notifications.
export async function getNotificationStats() {
  const stats = {
    total: 0,
    byStatus: {
      [NOTIFICATION_STATUS.PENDING]: 0,
      [NOTIFICATION_STATUS.SENT]: 0,
      [NOTIFICATION_STATUS.FAILED]: 0,
    },
    byChannel: {
      [NOTIFICATION_CHANNEL.EMAIL]: 0,
      [NOTIFICATION_CHANNEL.SMS]: 0,
    },
  };
  const count = (r, n = 1) => {
    stats.total += n;
    if (stats.byStatus[r.status] !== undefined) stats.byStatus[r.status] += n;
    if (stats.byChannel[r.channel] !== undefined) stats.byChannel[r.channel] += n;
  };

  const result = await historyQuery(
    'SELECT status, channel, count(*)::int AS n FROM notification_history GROUP BY status, channel',
    [],
  );
  if (result) {
    for (const row of result.rows) count(row, row.n);
  } else {
    for (const r of memory.values()) count(r);
  }
  return stats;
}

// Retries a previously failed notification.
export async function retryNotification(id, { deliver = defaultDeliver } = {}) {
  const record = await getNotificationById(id);
  if (record.status !== NOTIFICATION_STATUS.FAILED) {
    throw new HttpError(400, 'Only failed notifications can be retried.');
  }

  // Reset status to PENDING and re-dispatch
  record.status = NOTIFICATION_STATUS.PENDING;
  record.error = null;
  await persistRecord(record);

  let lastError = null;
  try {
    const res = await deliver({
      channel: record.channel,
      recipient: record.recipient,
      subject: record.subject,
      text: record.message,
    });

    if (res && res.success) {
      record.status = NOTIFICATION_STATUS.SENT;
      record.sentAt = new Date().toISOString();
      record.attempts = (record.attempts || 1) + 1;
      record.error = null;
      await persistRecord(record);
      return record;
    }
    lastError = safeError(res?.error || 'Delivery retry rejected by provider');
  } catch (err) {
    lastError = safeError(err.message || 'Retry network failure');
  }

  record.status = NOTIFICATION_STATUS.FAILED;
  record.failedAt = new Date().toISOString();
  record.attempts = (record.attempts || 1) + 1;
  record.error = lastError;
  await persistRecord(record);
  return record;
}

// ─── Test helpers ────────────────────────────────────────────────────────────

// Clears the in-memory cache (the database keeps its rows).
export function clearMemoryHistory() {
  memory.clear();
}

// Tests: keep history in memory only, so they never read or write a shared database.
export function useMemoryStoreOnly(on = true) {
  memoryOnly = on;
}
