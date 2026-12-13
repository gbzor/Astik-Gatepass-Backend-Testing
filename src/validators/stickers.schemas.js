// Inputs for the campus sticker application routes (/api/sticker-applications).
import { z } from 'zod';
import {
  CAMPUS_UTC_OFFSET,
  DAY_MS,
  DOCUMENT_TYPES,
  MEMBER_ROLES,
  REJECTION_REASON_MAX_LENGTH,
  REJECTION_REASON_MIN_LENGTH,
  STICKER_MAX_VALIDITY_DAYS,
  STICKER_NUMBER_MAX_LENGTH,
  STICKER_NUMBER_PATTERN,
  STICKER_SORT_FIELDS,
  STICKER_STATUSES,
  WEEK_DAYS,
} from '../config/constants.js';
import {
  checkDateRange, dateRange, order, pagination, searchText, sortBy,
} from './common.schemas.js';

const status = z.enum(STICKER_STATUSES, { error: `Status must be one of: ${STICKER_STATUSES.join(', ')}.` });

// POST /api/sticker-applications: the signed-in student or faculty member applies for one of
// their own vehicles. The applicant always comes from the session, never from the body.
export const submitApplicationSchema = z.object({
  vehicleId: z.uuid('Choose one of your registered vehicles.'),
});

// Printed on the physical sticker, e.g. "2026-0001" or "FAC-0042". Stored in capitals.
export const stickerNumber = z.string().trim().toUpperCase()
  .min(1, 'Enter the sticker number.')
  .max(STICKER_NUMBER_MAX_LENGTH, `Use ${STICKER_NUMBER_MAX_LENGTH} characters or fewer.`)
  .regex(STICKER_NUMBER_PATTERN, 'Use letters, numbers and hyphens only.')
  .regex(/[A-Z0-9]/, 'Enter a valid sticker number.');

// A date from an <input type="date"> ("2027-06-30") means the END of that day in campus time.
// A full ISO date-time with a time zone ("2027-06-30T17:00:00+08:00") is used as given.
const expiresAt = z.union([
  z.iso.date().transform((d) => new Date(`${d}T23:59:59.999${CAMPUS_UTC_OFFSET}`)),
  z.iso.datetime({ offset: true }).transform((d) => new Date(d)),
], { error: 'Use a date like 2027-06-30.' })
  .refine((d) => d.getTime() > Date.now(), 'The expiry date must be in the future.')
  .refine(
    (d) => d.getTime() <= Date.now() + STICKER_MAX_VALIDITY_DAYS * DAY_MS,
    `A sticker can be valid for at most ${STICKER_MAX_VALIDITY_DAYS} days.`,
  );

// PATCH /api/sticker-applications/:id/approve (admin)
// If expiresAt is omitted, it defaults to exactly 2 years upon approval in stickers.service.js.
// allowedDays: the sticker restriction, the days of the week it may enter, e.g.
// ["mon","tue","wed","thu","fri"]. Left out or [] = every day.
export const approveApplicationSchema = z.object({
  stickerNumber,
  expiresAt: expiresAt.optional(),
  allowedDays: z.array(z.enum(WEEK_DAYS, { error: `Use day names: ${WEEK_DAYS.join(', ')}.` }))
    .max(WEEK_DAYS.length * 2, 'Too many days.')
    .optional(),
});

// /api/sticker-applications/:id/documents/:type
export const documentParams = z.object({
  id: z.uuid('Invalid record ID.'),
  type: z.enum(DOCUMENT_TYPES, { error: `Document must be one of: ${DOCUMENT_TYPES.join(', ')}.` }),
});

// PATCH /api/sticker-applications/:id/reject (admin). The reason is shown to the applicant.
// Line breaks are allowed; other invisible control characters are not.
export const rejectApplicationSchema = z.object({
  reason: z.string().trim()
    .min(REJECTION_REASON_MIN_LENGTH, `Tell the applicant why (at least ${REJECTION_REASON_MIN_LENGTH} characters).`)
    .max(REJECTION_REASON_MAX_LENGTH, `Use ${REJECTION_REASON_MAX_LENGTH} characters or fewer.`)
    .refine((v) => !/\p{Cc}/u.test(v.replace(/\r?\n/g, '')), 'Remove special or invisible characters.'),
});

// POST /api/sticker-applications/reminders (admin)
export const triggerRemindersSchema = z.object({
  targetMonths: z.number().int().positive().optional(),
});

// GET /api/sticker-applications/mine?status=pending
export const listMyApplicationsQuery = z.object({
  status: status.optional(),
});

// GET /api/sticker-applications?status=pending&q=abc&from=2026-08-01&page=1&limit=20&sort=createdAt&order=desc (admin)
// from/to filter by the date the application was sent.
export const listApplicationsQuery = z.object({
  status: status.optional(),
  applicantRole: z.enum(MEMBER_ROLES).optional(),
  applicantId: z.uuid('Invalid applicant ID.').optional(),
  vehicleId: z.uuid('Invalid vehicle ID.').optional(),
  q: searchText,
  ...dateRange,
  sort: sortBy(STICKER_SORT_FIELDS),
  order,
  ...pagination,
}).superRefine(checkDateRange);
