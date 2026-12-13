// Validation schemas for notification management and admin announcement routes (/api/notifications).
import { z } from 'zod';
import {
  ANNOUNCEMENT_MAX_SELECTED_USERS,
  ANNOUNCEMENT_MESSAGE_MAX_LENGTH,
  ANNOUNCEMENT_MESSAGE_MIN_LENGTH,
  ANNOUNCEMENT_TARGET,
  ANNOUNCEMENT_TARGETS,
  ANNOUNCEMENT_TITLE_MAX_LENGTH,
  ANNOUNCEMENT_TITLE_MIN_LENGTH,
  NOTIFICATION_CHANNEL,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_RECIPIENT_FILTER_MAX_LENGTH,
  NOTIFICATION_STATUSES,
  PAGE_NUMBER_MAX,
  PAGE_SIZE_DEFAULT,
  PAGE_SIZE_MAX,
} from '../config/constants.js';

// GET /api/notifications?status=sent&channel=email&recipient=juan&page=1&limit=20 (admin)
export const listNotificationsQuery = z.object({
  status: z.enum(NOTIFICATION_STATUSES).optional(),
  channel: z.enum(NOTIFICATION_CHANNELS).optional(),
  recipient: z.string().trim()
    .max(NOTIFICATION_RECIPIENT_FILTER_MAX_LENGTH, `Use ${NOTIFICATION_RECIPIENT_FILTER_MAX_LENGTH} characters or fewer.`)
    .optional(),
  page: z.coerce.number().int().min(1).max(PAGE_NUMBER_MAX).default(1),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
});

// POST /api/notifications/announcements (admin)
// Supports targeting all active members, student/faculty categories, or selected user IDs.
export const adminAnnouncementSchema = z.object({
  title: z.string().trim()
    .min(ANNOUNCEMENT_TITLE_MIN_LENGTH, `Enter a title of at least ${ANNOUNCEMENT_TITLE_MIN_LENGTH} characters.`)
    .max(ANNOUNCEMENT_TITLE_MAX_LENGTH, `Use ${ANNOUNCEMENT_TITLE_MAX_LENGTH} characters or fewer.`)
    .refine((v) => !/\p{Cc}/u.test(v), 'Remove special or invisible characters.'),
  message: z.string().trim()
    .min(ANNOUNCEMENT_MESSAGE_MIN_LENGTH, `Enter a message of at least ${ANNOUNCEMENT_MESSAGE_MIN_LENGTH} characters.`)
    .max(ANNOUNCEMENT_MESSAGE_MAX_LENGTH, `Use ${ANNOUNCEMENT_MESSAGE_MAX_LENGTH} characters or fewer.`)
    .refine((v) => !/\p{Cc}/u.test(v.replace(/\r?\n/g, '')), 'Remove special or invisible characters.'),
  target: z.enum(ANNOUNCEMENT_TARGETS, {
    error: `Target must be one of: ${ANNOUNCEMENT_TARGETS.join(', ')}.`,
  }).default(ANNOUNCEMENT_TARGET.ALL),
  userIds: z.array(z.uuid('Invalid user ID.'))
    .max(ANNOUNCEMENT_MAX_SELECTED_USERS, `Select at most ${ANNOUNCEMENT_MAX_SELECTED_USERS} users per announcement.`)
    .optional(),
  channels: z.array(z.enum(NOTIFICATION_CHANNELS, {
    error: `Channel must be one of: ${NOTIFICATION_CHANNELS.join(', ')}.`,
  }))
    .min(1, 'Select at least one delivery channel.')
    .transform((arr) => [...new Set(arr)])
    .default([NOTIFICATION_CHANNEL.EMAIL, NOTIFICATION_CHANNEL.SMS]),
}).superRefine((data, ctx) => {
  if (data.target === ANNOUNCEMENT_TARGET.SELECTED && (!data.userIds || data.userIds.length === 0)) {
    ctx.addIssue({
      code: 'custom',
      path: ['userIds'],
      message: 'Select at least one user ID when targeting selected users.',
    });
  } else if (data.target !== ANNOUNCEMENT_TARGET.SELECTED && data.userIds && data.userIds.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['userIds'],
      message: `Only include userIds when target is '${ANNOUNCEMENT_TARGET.SELECTED}'.`,
    });
  }
});
