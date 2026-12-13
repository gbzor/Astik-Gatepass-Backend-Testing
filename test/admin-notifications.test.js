// Run with: npm test
// Tests for Admin Notification Integration (announcements, categories, selected users)
// and Testing & Security requirements (validation, XSS safety, RBAC, credentials hygiene).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANNOUNCEMENT_TARGET,
  NOTIFICATION_CHANNEL,
  ROLE,
  SMS_MAX_LENGTH,
} from '../src/config/constants.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/astik_test';
process.env.SMTP_HOST = '';
process.env.SMTP_PASS = 'super-secret-smtp-password';
process.env.SMS_PROVIDER = 'console';
process.env.SMS_API_KEY = 'super-secret-sms-key';

const { env } = await import('../src/config/env.js');
const { requireRole } = await import('../src/middleware/auth.js');
const {
  adminAnnouncementSchema,
  listNotificationsQuery,
} = await import('../src/validators/notifications.schemas.js');
const {
  buildAnnouncementTemplates,
  sendAdminAnnouncement,
} = await import('../src/services/notify.service.js');
const {
  clearMemoryHistory,
  useMemoryStoreOnly,
  listNotifications,
  getNotificationStats,
} = await import('../src/services/notifications.service.js');
// Memory only: these tests must not read or write a shared database's notification history.
useMemoryStoreOnly();

const SAMPLE_STUDENT = {
  id: '11111111-1111-4111-8111-111111111111',
  role: ROLE.STUDENT,
  firstName: 'Ana',
  lastName: 'Reyes',
  email: 'ana@gbox.adnu.edu.ph',
  contactNumber: '+639171234567',
};

const SAMPLE_FACULTY = {
  id: '22222222-2222-4222-8222-222222222222',
  role: ROLE.FACULTY,
  firstName: 'Carla',
  lastName: 'Mendoza',
  email: 'cmendoza@adnu.edu.ph',
  contactNumber: null,
};

test('adminAnnouncementSchema accepts all, student, faculty, and selected targets', () => {
  const all = adminAnnouncementSchema.parse({
    title: 'Parking Gate Schedule',
    message: 'Main gate opens at 5:30 AM tomorrow.',
    target: ANNOUNCEMENT_TARGET.ALL,
  });
  assert.equal(all.target, ANNOUNCEMENT_TARGET.ALL);
  assert.deepEqual(all.channels, [NOTIFICATION_CHANNEL.EMAIL, NOTIFICATION_CHANNEL.SMS]);

  const studentOnly = adminAnnouncementSchema.parse({
    title: 'Student Renewal Period',
    message: 'Student stickers are due for renewal next week.',
    target: ANNOUNCEMENT_TARGET.STUDENT,
    channels: [NOTIFICATION_CHANNEL.EMAIL],
  });
  assert.equal(studentOnly.target, ANNOUNCEMENT_TARGET.STUDENT);
  assert.deepEqual(studentOnly.channels, [NOTIFICATION_CHANNEL.EMAIL]);

  const facultyOnly = adminAnnouncementSchema.parse({
    title: 'Faculty Parking Zone Update',
    message: 'Reserved slots in Lot B are now active.',
    target: ANNOUNCEMENT_TARGET.FACULTY,
    channels: [NOTIFICATION_CHANNEL.SMS],
  });
  assert.equal(facultyOnly.target, ANNOUNCEMENT_TARGET.FACULTY);
  assert.deepEqual(facultyOnly.channels, [NOTIFICATION_CHANNEL.SMS]);

  const selected = adminAnnouncementSchema.parse({
    title: 'Sticker Pickup Notice',
    message: 'Please claim your sticker at the Security Office.',
    target: ANNOUNCEMENT_TARGET.SELECTED,
    userIds: [SAMPLE_STUDENT.id, SAMPLE_FACULTY.id],
  });
  assert.equal(selected.target, ANNOUNCEMENT_TARGET.SELECTED);
  assert.equal(selected.userIds.length, 2);
});

test('adminAnnouncementSchema rejects invalid payloads, missing userIds, and control characters', () => {
  // Missing userIds when target is 'selected'
  const missingUsers = adminAnnouncementSchema.safeParse({
    title: 'Selected Notice',
    message: 'Please visit the office.',
    target: ANNOUNCEMENT_TARGET.SELECTED,
  });
  assert.equal(missingUsers.success, false);
  assert.ok(missingUsers.error.issues.some((i) => i.path.includes('userIds')));

  // Passing userIds when target is 'student'
  const extraUsers = adminAnnouncementSchema.safeParse({
    title: 'Student Notice',
    message: 'General notice for students.',
    target: ANNOUNCEMENT_TARGET.STUDENT,
    userIds: [SAMPLE_STUDENT.id],
  });
  assert.equal(extraUsers.success, false);

  // Invalid UUID in userIds
  const badUuid = adminAnnouncementSchema.safeParse({
    title: 'Selected Notice',
    message: 'Valid message body.',
    target: ANNOUNCEMENT_TARGET.SELECTED,
    userIds: ['not-a-uuid'],
  });
  assert.equal(badUuid.success, false);

  // Control characters blocked in title and message
  const badControl = adminAnnouncementSchema.safeParse({
    title: 'Bad\u0000Title',
    message: 'Normal message.',
    target: ANNOUNCEMENT_TARGET.ALL,
  });
  assert.equal(badControl.success, false);

  // Valid query filter validation
  const q = listNotificationsQuery.parse({ status: 'sent', channel: 'email', page: '2', limit: '10' });
  assert.equal(q.page, 2);
  assert.equal(q.limit, 10);
  assert.equal(listNotificationsQuery.safeParse({ status: 'unknown' }).success, false);
});

test('buildAnnouncementTemplates escapes XSS payloads and caps SMS at 160 characters', () => {
  const { subject, html, smsMessage } = buildAnnouncementTemplates({
    title: '<script>alert("xss")</script> Urgent Notice',
    message: 'Line 1 with <b>tag</b>\nLine 2 & "quotes" ' + 'X'.repeat(200),
    categoryLabel: 'Student Announcement',
    recipientName: '<img src=x onerror=alert(1)>',
  });

  assert.ok(subject.includes('Urgent Notice'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<br>'));
  assert.ok(smsMessage.length <= SMS_MAX_LENGTH, `SMS length ${smsMessage.length} exceeded ${SMS_MAX_LENGTH}`);
  assert.ok(smsMessage.endsWith('...'));
});

test('sendAdminAnnouncement supports student, faculty, all, and selected users with mixed SMS & failure handling', async () => {
  clearMemoryHistory();

  // 1. Student category announcement
  const studentRes = await sendAdminAnnouncement(
    {
      actor: { id: 'admin-1' },
      title: 'Student Gate Pass Advisory',
      message: 'All student vehicles must display the 2026 sticker starting Monday.',
      target: ANNOUNCEMENT_TARGET.STUDENT,
      channels: [NOTIFICATION_CHANNEL.EMAIL, NOTIFICATION_CHANNEL.SMS],
    },
    {
      findRecipients: async ({ target }) => {
        assert.equal(target, ANNOUNCEMENT_TARGET.STUDENT);
        return { recipients: [SAMPLE_STUDENT], skippedUserIds: [] };
      },
    },
  );
  assert.equal(studentRes.totalRecipients, 1);
  assert.equal(studentRes.byCategory[ROLE.STUDENT], 1);
  assert.equal(studentRes.byCategory[ROLE.FACULTY], 0);
  assert.equal(studentRes.sentCount, 2); // 1 email + 1 sms
  assert.equal(studentRes.failedCount, 0);

  // 2. Duplicate announcement within window is suppressed
  const dupRes = await sendAdminAnnouncement(
    {
      actor: { id: 'admin-1' },
      title: 'Student Gate Pass Advisory',
      message: 'All student vehicles must display the 2026 sticker starting Monday.',
      target: ANNOUNCEMENT_TARGET.STUDENT,
      channels: [NOTIFICATION_CHANNEL.EMAIL, NOTIFICATION_CHANNEL.SMS],
    },
    {
      findRecipients: async () => ({ recipients: [SAMPLE_STUDENT], skippedUserIds: [] }),
    },
  );
  assert.equal(dupRes.suppressedCount, 2);
  assert.equal(dupRes.sentCount, 0);

  // 3. Selected users with missing contactNumber, skippedUserIds, and simulated email failure
  const missingId = '33333333-3333-4333-8333-333333333333';
  const selectedRes = await sendAdminAnnouncement(
    {
      actor: { id: 'admin-1' },
      title: 'Individual Notice',
      message: 'Please update your vehicle OR/CR record.',
      target: ANNOUNCEMENT_TARGET.SELECTED,
      userIds: [SAMPLE_FACULTY.id, missingId],
      channels: [NOTIFICATION_CHANNEL.EMAIL, NOTIFICATION_CHANNEL.SMS],
    },
    {
      findRecipients: async () => ({
        recipients: [SAMPLE_FACULTY],
        skippedUserIds: [missingId],
      }),
      dispatchEmailFn: async () => ({ success: false, status: 'failed', error: 'SMTP refused' }),
    },
  );
  assert.equal(selectedRes.totalRecipients, 1);
  assert.equal(selectedRes.byCategory[ROLE.FACULTY], 1);
  assert.equal(selectedRes.failedCount, 1);
  assert.equal(selectedRes.skippedSmsCount, 1);
  assert.deepEqual(selectedRes.skippedUserIds, [missingId]);

  // 4. Selected users with zero active matches throws 404
  await assert.rejects(
    () => sendAdminAnnouncement(
      {
        actor: { id: 'admin-1' },
        title: 'No Matches',
        message: 'Notice body here.',
        target: ANNOUNCEMENT_TARGET.SELECTED,
        userIds: [missingId],
      },
      {
        findRecipients: async () => ({ recipients: [], skippedUserIds: [missingId] }),
      },
    ),
    (err) => err.status === 404,
  );
});

test('security: notification endpoints enforce admin role and never expose provider credentials', async () => {
  const adminOnly = requireRole(ROLE.ADMIN);

  // Unauthenticated / missing user -> 403
  assert.throws(
    () => adminOnly({}, {}, () => {}),
    (err) => err.status === 403,
  );

  // Student and faculty roles refused -> 403
  for (const role of [ROLE.STUDENT, ROLE.FACULTY]) {
    assert.throws(
      () => adminOnly({ user: { id: 'u1', role } }, {}, () => {}),
      (err) => err.status === 403,
    );
  }

  // Admin role allowed
  let calledNext = false;
  adminOnly({ user: { id: 'a1', role: ROLE.ADMIN } }, {}, () => {
    calledNext = true;
  });
  assert.equal(calledNext, true);

  // Provider credentials are frozen and never leaked in notification API responses
  assert.ok(Object.isFrozen(env));
  assert.ok(Object.isFrozen(env.smtp));
  assert.ok(Object.isFrozen(env.sms));

  const historyText = JSON.stringify(await listNotifications());
  const statsText = JSON.stringify(await getNotificationStats());
  assert.ok(!historyText.includes('super-secret-smtp-password'));
  assert.ok(!historyText.includes('super-secret-sms-key'));
  assert.ok(!statsText.includes('super-secret-smtp-password'));
  assert.ok(!statsText.includes('super-secret-sms-key'));
});
