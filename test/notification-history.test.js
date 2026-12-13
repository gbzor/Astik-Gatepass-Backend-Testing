// Run with: npm test
// Notification history kept in the database: it survives a server restart (simulated by clearing the
// in-memory cache), so the admin's history, statistics and the duplicate check keep working.
// Also: provider errors are saved without full phone numbers or emails.
//
// Uses the separate, throwaway database in TEST_DATABASE_URL (it empties notification_history).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const testDb = process.env.TEST_DATABASE_URL;
if (!testDb) {
  throw new Error('TEST_DATABASE_URL is not set. Add a separate, empty test database to .env (see .env.example). '
    + 'The tests erase all data, so never point it at the real database.');
}
if (testDb === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL is the same as DATABASE_URL. Use a separate test database: the tests erase all data.');
}
process.env.DATABASE_URL = testDb;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.SMTP_HOST = '';
process.env.SMS_PROVIDER = 'console';

const { pool } = await import('../src/db/index.js');
const notifications = await import('../src/services/notifications.service.js');
const { NOTIFICATION_MEMORY_MAX } = await import('../src/config/constants.js');

const ok = async () => ({ success: true });

before(async () => {
  await pool.query(await readFile(new URL('../src/db/schema.sql', import.meta.url), 'utf8'));
  await pool.query('TRUNCATE notification_history');
  notifications.useMemoryStoreOnly(false);
  notifications.clearMemoryHistory();
});

after(async () => {
  await pool.end();
});

test('history, statistics and lookups still work after a restart', async () => {
  const sent = await notifications.dispatchEmail({
    to: 'ana@adnu.edu.ph', subject: 'Approved', text: 'Your sticker was approved.', deduplicationKey: 'h-1', deliver: ok,
  });
  await notifications.dispatchSms({ to: '+639171234567', message: 'Approved', deduplicationKey: 'h-2', deliver: ok });

  notifications.clearMemoryHistory(); // what a restart does to server memory

  const list = await notifications.listNotifications({});
  assert.equal(list.total, 2);
  assert.equal(typeof list.notifications[0].createdAt, 'string');
  const stats = await notifications.getNotificationStats();
  assert.equal(stats.total, 2);
  assert.equal(stats.byStatus.sent, 2);
  assert.equal(stats.byChannel.sms, 1);
  const one = await notifications.getNotificationById(sent.id);
  assert.equal(one.recipient, 'ana@adnu.edu.ph');
  assert.equal(one.status, 'sent');
});

test('the duplicate check survives a restart', async () => {
  notifications.clearMemoryHistory();
  const again = await notifications.dispatchEmail({
    to: 'ana@adnu.edu.ph', subject: 'Approved', text: 'Your sticker was approved.', deduplicationKey: 'h-1', deliver: ok,
  });
  assert.equal(again.suppressed, true);
});

test('a failed message is saved without the full number, and can be retried after a restart', async () => {
  const failed = await notifications.dispatchSms({
    to: '+639179876543',
    message: 'Hello',
    retryDelayMs: 1,
    deliver: async () => ({ success: false, error: "Invalid 'To' number +639179876543 (contact juan.cruz@adnu.edu.ph)" }),
  });
  assert.equal(failed.status, 'failed');
  notifications.clearMemoryHistory();

  const stored = await notifications.getNotificationById(failed.id);
  assert.doesNotMatch(stored.error, /9876543|juan\.cruz/);
  assert.match(stored.error, /\+63917\*\*\*\*543/);
  assert.match(stored.error, /j\*\*\*@adnu\.edu\.ph/);

  const retried = await notifications.retryNotification(failed.id, { deliver: ok });
  assert.equal(retried.status, 'sent');
  notifications.clearMemoryHistory();
  assert.equal((await notifications.getNotificationById(failed.id)).status, 'sent');
});

test('the recipient filter matches % and _ literally', async () => {
  const all = await notifications.listNotifications({ recipient: '%' });
  assert.equal(all.total, 0);
  const some = await notifications.listNotifications({ recipient: 'ADNU.edu' });
  assert.equal(some.total, 1);
});

test('server memory holds at most NOTIFICATION_MEMORY_MAX notifications', async () => {
  notifications.useMemoryStoreOnly(true); // memory-only: proves the cache never grows past its limit
  notifications.clearMemoryHistory();
  for (let i = 0; i < NOTIFICATION_MEMORY_MAX + 20; i += 1) {
    await notifications.dispatchSms({ to: '+639170000000', message: `m${i}`, deliver: ok });
  }
  const { total } = await notifications.listNotifications({ limit: 1 });
  assert.equal(total, NOTIFICATION_MEMORY_MAX);
  notifications.useMemoryStoreOnly(false);
});
